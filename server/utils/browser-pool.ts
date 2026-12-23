import { chromium, type Browser, type BrowserContext, type BrowserContextOptions } from 'playwright-core'

/**
 * 多 Chrome 实例 Context 池。
 *
 * 每个 Browserless 端点对应一个常驻 Chrome；任务按负载分配到最空闲实例，
 * 在该实例内创建隔离 BrowserContext。Chrome 实例由池拥有，任务只拥有 Context。
 */
interface ChromeSlot {
  endpoint: string
  browser: Browser | null
  contexts: Set<BrowserContext>
  /** 正在 newContext 的数量：并发选槽时立即占位，避免都挤到第一个 slot */
  pending: number
  limit: number
  healthy: boolean
  lastCheckAt: number
  connecting: Promise<void> | null
}

type FailureListener = (endpoint: string, reason: string) => void

const CONNECT_TIMEOUT = 90_000
const CONNECT_RETRIES = 2
const ACQUIRE_TIMEOUT_MS = 15_000

const slots: ChromeSlot[] = []
const failureListeners = new Set<FailureListener>()
let initPromise: Promise<void> | null = null
let healthTimer: ReturnType<typeof setInterval> | null = null

function poolConfig() {
  const cfg = useRuntimeConfig()
  return {
    endpoints: String(cfg.browserlessEndpoints || cfg.browserlessEndpoint || 'ws://browserless-1:3000')
      .split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean),
    limit: Math.max(1, Number(cfg.contextsPerChrome) || 6),
    healthIntervalMs: Math.max(2000, Number(cfg.browserHealthIntervalMs) || 10_000),
    token: String(cfg.browserlessToken || ''),
  }
}

async function connectChrome(endpoint: string): Promise<Browser> {
  const url = `${endpoint}?token=${encodeURIComponent(poolConfig().token)}`
  let lastErr: unknown
  for (let attempt = 1; attempt <= CONNECT_RETRIES; attempt++) {
    try {
      return await chromium.connectOverCDP(url, { timeout: CONNECT_TIMEOUT })
    } catch (err) {
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      if (attempt < CONNECT_RETRIES) {
        console.warn(`[pool] 连接 ${endpoint} 失败（${attempt}/${CONNECT_RETRIES}）：${msg}；2s 后重试`)
        await new Promise(resolve => setTimeout(resolve, 2000))
      } else {
        console.error(`[pool] 连接 ${endpoint} 最终失败：${msg}`)
      }
    }
  }
  throw lastErr
}

function markUnhealthy(slot: ChromeSlot, reason: string) {
  if (!slot.healthy && !slot.browser) return
  slot.healthy = false
  slot.lastCheckAt = Date.now()
  console.error(`[pool] 实例不可用 endpoint=${slot.endpoint} reason=${reason}`)
  for (const listener of failureListeners) {
    try { listener(slot.endpoint, reason) } catch { /* 监听方异常不影响池 */ }
  }
}

async function connectSlot(slot: ChromeSlot): Promise<void> {
  if (slot.browser) await slot.browser.close().catch(() => {})
  const browser = await connectChrome(slot.endpoint)
  slot.browser = browser
  slot.contexts.clear()
  slot.pending = 0
  slot.healthy = true
  slot.lastCheckAt = Date.now()
  browser.on('disconnected', () => markUnhealthy(slot, '浏览器连接断开'))
  console.log(`[pool] 实例就绪 endpoint=${slot.endpoint} limit=${slot.limit}`)
}

function rebuildSlot(slot: ChromeSlot): Promise<void> {
  if (slot.connecting) return slot.connecting
  slot.connecting = connectSlot(slot)
    .catch((err) => {
      console.error(`[pool] 重建实例失败 endpoint=${slot.endpoint}: ${err instanceof Error ? err.message : String(err)}`)
      throw err
    })
    .finally(() => { slot.connecting = null })
  return slot.connecting
}

async function healthCheck(): Promise<void> {
  for (const slot of slots) {
    if (!slot.browser || !slot.healthy) {
      void rebuildSlot(slot).catch(() => {})
      continue
    }
    let session: Awaited<ReturnType<Browser['newBrowserCDPSession']>> | null = null
    try {
      session = await slot.browser.newBrowserCDPSession()
      await session.send('Browser.getVersion')
      slot.lastCheckAt = Date.now()
    } catch (err) {
      markUnhealthy(slot, `健康检查失败：${err instanceof Error ? err.message : String(err)}`)
      await slot.browser.close().catch(() => {})
      slot.browser = null
      slot.contexts.clear()
      void rebuildSlot(slot).catch(() => {})
    } finally {
      await session?.detach().catch(() => {})
    }
  }
}

export async function initBrowserPool(): Promise<void> {
  if (initPromise) return initPromise
  initPromise = (async () => {
    const { endpoints, limit, healthIntervalMs } = poolConfig()
    for (const endpoint of endpoints) {
      const slot: ChromeSlot = {
        endpoint, browser: null, contexts: new Set(), pending: 0, limit,
        healthy: false, lastCheckAt: 0, connecting: null,
      }
      slots.push(slot)
      await connectSlot(slot)
    }
    if (!healthTimer) {
      healthTimer = setInterval(() => { void healthCheck() }, healthIntervalMs)
      healthTimer.unref?.()
      console.log(`[pool] 健康检查已启动 interval=${healthIntervalMs}ms`)
    }
  })().catch(async (err) => {
    for (const slot of slots) {
      await slot.browser?.close().catch(() => {})
      slot.browser = null
      slot.contexts.clear()
    }
    slots.length = 0
    initPromise = null
    throw err
  })
  return initPromise
}

function slotLoad(s: ChromeSlot): number {
  return s.contexts.size + s.pending
}
function pickSlot(): ChromeSlot | null {
  const candidates = slots.filter(s => s.healthy && s.browser && slotLoad(s) < s.limit)
  if (!candidates.length) return null
  candidates.sort((a, b) => (slotLoad(a) / a.limit) - (slotLoad(b) / b.limit) || slotLoad(a) - slotLoad(b))
  return candidates[0] ?? null
}

export interface BrowserLease {
  context: BrowserContext
  endpoint: string
  release: () => Promise<void>
}

export async function acquireBrowserContext(options: BrowserContextOptions): Promise<BrowserLease> {
  await initBrowserPool()
  const deadline = Date.now() + ACQUIRE_TIMEOUT_MS
  while (true) {
    const slot = pickSlot()
    if (slot && slot.browser) {
      slot.pending++ // 立即占位，后续并发请求会看到负载并选其它 slot
      let context: BrowserContext
      try {
        context = await slot.browser.newContext(options)
      } catch (err) {
        slot.pending--
        markUnhealthy(slot, `newContext 失败：${err instanceof Error ? err.message : String(err)}`)
        void rebuildSlot(slot).catch(() => {})
        continue
      }
      slot.pending--
      slot.contexts.add(context)
      let released = false
      return {
        context,
        endpoint: slot.endpoint,
        release: async () => {
          if (released) return
          released = true
          slot.contexts.delete(context)
          await context.close().catch(() => {})
        },
      }
    }
    if (Date.now() >= deadline) throw new Error('没有可用的浏览器 Context 槽位')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

export function onBrowserFailure(endpoint: string | undefined, listener: (reason: string) => void): () => void {
  const wrapped: FailureListener = (ep, reason) => { if (!endpoint || ep === endpoint) listener(reason) }
  failureListeners.add(wrapped)
  return () => { failureListeners.delete(wrapped) }
}

export function browserPoolCapacity(): number {
  const { endpoints, limit } = poolConfig()
  return endpoints.length * limit
}

export function browserPoolStatus() {
  return {
    capacity: browserPoolCapacity(),
    browsers: slots.map(s => ({
      endpoint: s.endpoint,
      healthy: s.healthy,
      activeContexts: s.contexts.size,
      pending: s.pending,
      limit: s.limit,
      lastCheckAt: s.lastCheckAt,
    })),
  }
}

export async function shutdownBrowserPool(): Promise<void> {
  if (healthTimer) { clearInterval(healthTimer); healthTimer = null }
  failureListeners.clear()
  for (const slot of slots) {
    await slot.browser?.close().catch(() => {})
    slot.browser = null
    slot.contexts.clear()
  }
  slots.length = 0
  initPromise = null
}
