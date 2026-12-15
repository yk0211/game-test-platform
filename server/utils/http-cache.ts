/**
 * 跨 Context 共享的静态资源内存缓存。
 *
 * Browserless 里每个 Playwright Context 都是隔离的，HTTP 缓存不共享；多开时同一份
 * JS/CSS/图片会被每个窗口重复下载。这里只缓存明确可缓存的静态 GET 资源，
 * 动态 API / RSC 数据 / 带 Set-Cookie 的响应一律放行，避免串号或拿到过期业务数据。
 */

export interface CacheEntry {
  status: number
  headers: Record<string, string>
  body: Buffer
  at: number
}

const g = globalThis as typeof globalThis & { __gameTestHttpCache?: Map<string, CacheEntry> }
if (!g.__gameTestHttpCache) g.__gameTestHttpCache = new Map()
const cache = g.__gameTestHttpCache!

/**
 * 同 URL 的在途下载：多开时若多个 Context 同时发现缓存未命中，只允许一个真正走网络，
 * 其余等待同一份结果。避免重复下载，更关键是防止被中断的半截响应覆盖缓存
 * （这是“缓存文件不完整”的主要来源）。
 */
interface PendingFill {
  promise: Promise<CacheEntry | undefined>
  settle: (entry?: CacheEntry) => void
}
const pendingFills = new Map<string, PendingFill>()
/** 兜底超时：事件缺失时也不能让后续请求永久挂住 */
const FILL_TIMEOUT_MS = 60_000

/** 缓存未命中时，若同 URL 正在下载，返回其结果的等待 Promise */
export function getHttpCachePending(url: string): Promise<CacheEntry | undefined> | undefined {
  return pendingFills.get(url)?.promise
}

/** 开启一次真实下载；同 URL 已有在途下载时不要重复调用 */
export function beginHttpCacheFill(url: string): void {
  if (pendingFills.has(url)) return
  let resolveFill!: (entry?: CacheEntry) => void
  const promise = new Promise<CacheEntry | undefined>(resolve => { resolveFill = resolve })
  let timer: ReturnType<typeof setTimeout> | undefined
  const fill: PendingFill = {
    promise,
    settle: (entry) => {
      if (timer) clearTimeout(timer)
      if (pendingFills.get(url) === fill) pendingFills.delete(url)
      resolveFill(entry)
    },
  }
  pendingFills.set(url, fill)
  timer = setTimeout(() => fill.settle(undefined), FILL_TIMEOUT_MS)
}

/** 下载结束（成功 / 失败 / 放弃）时唤醒所有等待者 */
export function settleHttpCacheFill(url: string, entry?: CacheEntry): void {
  pendingFills.get(url)?.settle(entry)
}

const TTL_MS = 30 * 60_000
const MAX_BYTES = 64 * 1024 * 1024
const MAX_ENTRY_BYTES = 2 * 1024 * 1024

const SKIP_HEADERS = new Set([
  'content-encoding', 'content-length', 'transfer-encoding', 'connection',
  'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'upgrade', 'set-cookie',
])

const STATIC_PATH = /\.(?:js|mjs|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|mp3|m4a|mp4)(?:\?|$)|\/_next\/static\/|\/assets\//i

export function isCacheableUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return STATIC_PATH.test(u.pathname + u.search)
  } catch {
    return false
  }
}

/** 命中且未过期的缓存；不命中返回 undefined */
export function getHttpCache(url: string): CacheEntry | undefined {
  const entry = cache.get(url)
  if (!entry) return undefined
  if (Date.now() - entry.at > TTL_MS) {
    cache.delete(url)
    return undefined
  }
  return entry
}

/**
 * 写入缓存并按总字节数淘汰最旧条目，保证内存有界。
 * 只接收完整响应；不完整（被中断/截断）的 body 一律拒绝入缓存。
 * @returns 实际写入的条目；被拒绝时返回 undefined
 */
export function setHttpCache(url: string, status: number, headers: Record<string, string>, body: Buffer): CacheEntry | undefined {
  if (!body.length || body.length > MAX_ENTRY_BYTES) return undefined
  const cc = headers['cache-control'] || headers['Cache-Control'] || ''
  if (/no-store|private|max-age=0/i.test(cc)) return undefined
  const vary = headers['vary'] || headers['Vary'] || ''
  if (/\b(cookie|authorization|origin)\b/i.test(vary)) return undefined

  // Playwright 的 body() 返回浏览器解压后的字节，因此只有在原始响应没有
  // content-encoding 时，长度才应与 content-length 严格相等。响应被中断时
  // body() 可能只拿到前半截，长度校验能挡住这类不完整文件进入共享缓存。
  const encoding = headers['content-encoding'] || headers['Content-Encoding'] || ''
  const declaredLength = headers['content-length'] ?? headers['Content-Length']
  if (!encoding && declaredLength !== undefined) {
    const expected = Number(declaredLength)
    if (!Number.isFinite(expected) || expected !== body.length) return undefined
  }

  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (!SKIP_HEADERS.has(k.toLowerCase())) clean[k] = v
  }
  // 以实际缓存字节为准写入长度，避免 fulfill 时浏览器按旧长度截断/一直等待
  clean['content-length'] = String(body.length)

  const entry: CacheEntry = { status, headers: clean, body, at: Date.now() }
  cache.delete(url)
  cache.set(url, entry)

  let total = 0
  for (const e of cache.values()) total += e.body.byteLength
  while (total > MAX_BYTES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    const removed = cache.get(oldest)
    cache.delete(oldest)
    if (removed) total -= removed.body.byteLength
  }
  return entry
}

/** 标记刚从缓存 fulfill 的 URL，避免响应事件把同一份 body 反复写回缓存 */
const recentHits = new Map<string, number>()
export function markCacheHit(url: string): void {
  recentHits.set(url, Date.now())
  if (recentHits.size > 500) {
    const cutoff = Date.now() - 10_000
    for (const [key, at] of recentHits) if (at < cutoff) recentHits.delete(key)
  }
}
export function isRecentCacheHit(url: string): boolean {
  const at = recentHits.get(url)
  if (!at) return false
  if (Date.now() - at > 10_000) { recentHits.delete(url); return false }
  return true
}

export function clearHttpCache(): void {
  cache.clear()
  recentHits.clear()
  for (const url of [...pendingFills.keys()]) settleHttpCacheFill(url)
}

export function httpCacheStats() {
  let bytes = 0
  for (const e of cache.values()) bytes += e.body.byteLength
  return { entries: cache.size, bytes }
}
