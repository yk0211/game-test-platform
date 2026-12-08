import { chromium, type Browser, type BrowserContext, type Page, type CDPSession } from 'playwright-core'
import { parse as parseYaml } from 'yaml'
import { COCOS_BRIDGE_SOURCE } from './cocos-bridge'
import { NET_GUARD_SOURCE } from './net-guard'
import { FrameRecorder } from './recorder'
import { broadcastFrame, frameHash } from './frame-cache'
import { bus, eventTopic, statusTopic, takeoverTopic, takeoverResultTopic, commandTopic, commandResultTopic, viewerTopic, viewerCount, clearViewers, consoleViewerCount, clearConsoleViewers } from './bus'
import { pushConsole, takeConsoleAll, clearConsole, toJsonl } from './console-buffer'
import { findDeviceCommand, type DeviceCommand } from './device-commands'
import { waitFinish } from './finish-signal'
import { getGamesForUser, getCasesForUser, getRun, saveRun } from './store'
import { artifactKey, putObject } from './s3'
import type { DeviceProfile, DeviceRun, RunEvent, RunRecord, WsClientMessage } from '#shared/types'

const cfg = useRuntimeConfig()

/**
 * 生效 DPR：把高 DPR 设备压到上限，降低 captureScreenshot 编码开销与多实例帧率抖动。
 * 上限为 0/未配置时保留设备原始 DPR（真机模拟）。
 */
function effDpr(device: DeviceProfile): number {
  const cap = Number(cfg.hiResDprCap) || 0
  const raw = device.descriptor.deviceScaleFactor || 1
  return cap > 0 ? Math.min(raw, cap) : raw
}

/** 浏览器启动参数：无 GPU 环境用 SwiftShader 软渲染 */
const LAUNCH_ARGS = [
  '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required',
  '--disable-dev-shm-usage', '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
]

/** screencast 帧质量：比 q65 清晰，代价是带宽与 CDP 编码开销上升（10 路并发时更明显） */
const SCREENCAST_QUALITY = 88
/** 单张高清截图质量：用户点「截图」或旋转后抓帧时使用，不影响持续帧流 */
const STILL_QUALITY = 90

interface Session {
  browser: Browser
  context: BrowserContext
  page: Page
  cdp: CDPSession
}

/**
 * CDP 连接超时与重试：browserless 冷启动 Chrome（含 SwiftShader 软渲染）可能超过
 * Playwright 默认 30s，提到 90s 并重试一次，避免冷启动/偶发抖动被直接判为失败。
 */
const CDP_CONNECT_TIMEOUT = 90_000
const CDP_CONNECT_RETRIES = 2

/** 带重试的 CDP 连接，失败时打印明确日志（含端点与原因），便于排障。 */
async function connectBrowser(url: string, endpoint: string): Promise<Browser> {
  let lastErr: unknown
  for (let attempt = 1; attempt <= CDP_CONNECT_RETRIES; attempt++) {
    try {
      return await chromium.connectOverCDP(url, { timeout: CDP_CONNECT_TIMEOUT })
    } catch (err) {
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      if (attempt < CDP_CONNECT_RETRIES) {
        console.warn(`[cdp] 连接 ${endpoint} 失败（第 ${attempt}/${CDP_CONNECT_RETRIES} 次）：${msg}；2s 后重试`)
        await new Promise(resolve => setTimeout(resolve, 2000))
      } else {
        console.error(`[cdp] 连接 ${endpoint} 最终失败（共 ${CDP_CONNECT_RETRIES} 次）：${msg}`)
      }
    }
  }
  throw lastErr
}

/**
 * 打开一个 Browserless 会话并按设备画像做模拟。
 * 多端点时按设备序号轮询：两台设备分散到不同容器，避免单点故障或资源竞争一起挂。
 */
async function openSession(device: DeviceProfile, deviceIdx = 0): Promise<Session> {
  const endpoints = String(cfg.browserlessEndpoints || cfg.browserlessEndpoint || 'ws://browserless-1:3000')
    .split(',').map(s => s.trim()).filter(Boolean)
  const base = endpoints[deviceIdx % endpoints.length]!.replace(/\/$/, '')
  const launch = encodeURIComponent(JSON.stringify({ headless: false, args: LAUNCH_ARGS }))
  const url = `${base}?token=${encodeURIComponent(cfg.browserlessToken)}&launch=${launch}`
  const browser = await connectBrowser(url, base)
  const context = await browser.newContext({
    viewport: device.descriptor.viewport,
    deviceScaleFactor: effDpr(device),
    isMobile: device.descriptor.isMobile,
    hasTouch: device.descriptor.hasTouch,
    userAgent: device.descriptor.userAgent,
  })
  await context.addInitScript({ content: COCOS_BRIDGE_SOURCE })
  // 网络守卫：包装 WebSocket，使“断线”能关闭已建立的长连接（CDP offline 拦不住存量连接）
  await context.addInitScript({ content: NET_GUARD_SOURCE })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  // 双保险：connectOverCDP 下 newContext 的模拟参数偶发不生效，显式用 CDP 再锁一次真实视口
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: device.descriptor.viewport.width,
    height: device.descriptor.viewport.height,
    screenWidth: device.descriptor.viewport.width,
    screenHeight: device.descriptor.viewport.height,
    deviceScaleFactor: effDpr(device),
    mobile: device.descriptor.isMobile,
    screenOrientation: { type: 'portraitPrimary', angle: 0 },
  })
  // Network 域必须先启用，emulateNetworkConditions 才能稳定作用于 HTTP/WebSocket 请求
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: device.network.offline,
    downloadThroughput: device.network.downloadThroughput,
    uploadThroughput: device.network.uploadThroughput,
    latency: device.network.latency,
  })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: device.cpuThrottle })
  return { browser, context, page, cdp }
}

/** 记录事件：同时写内存事件数组与 WS 广播 */
function emitEvent(run: RunRecord, dr: DeviceRun, deviceIdx: number, e: RunEvent) {
  dr.events.push(e)
  bus.emit(eventTopic(run.id), { runId: run.id, deviceIdx, event: e })
}

/**
 * 挂载 console / pageerror / requestfailed 采集。
 *
 * console 打印仅在有人观看该路时采集（画面 watching 或日志页查看），
 * 无人观看时游戏的每帧日志会撑爆内存与报告，故直接丢弃——这是省资源的代价。
 * console 写入环形缓冲（实时补发）+ 走 WS 广播，但不塞进 dr.events（避免无限增长）；
 * pageerror / requestfailed 量小且对报告有价值，始终写 dr.events。
 */
function attachCollectors(run: RunRecord, dr: DeviceRun, deviceIdx: number, page: Page) {
  page.on('console', (msg) => {
    if (viewerCount(run.id, deviceIdx) === 0 && consoleViewerCount(run.id, deviceIdx) === 0) return
    const level = msg.type() === 'error' ? 'error' : msg.type() === 'warning' ? 'warn' : 'info'
    const e: RunEvent = { ts: Date.now(), level, type: 'console', text: msg.text().slice(0, 1000) }
    pushConsole(run.id, deviceIdx, e)
    bus.emit(eventTopic(run.id), { runId: run.id, deviceIdx, event: e })
  })
  page.on('pageerror', (err) => {
    emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'error', type: 'pageerror', text: err.message.slice(0, 1000) })
  })
  page.on('requestfailed', (req) => {
    emitEvent(run, dr, deviceIdx, {
      ts: Date.now(), level: 'warn', type: 'request_failed',
      text: `${req.method()} ${req.url()} - ${req.failure()?.errorText || ''}`.slice(0, 1000),
    })
  })
}

/**
 * 执行配置命令：在指定 frame 上下文里跑服务端写死的 JS 表达式，并把返回值回执给前端。
 *
 * frame 选择规则（与游戏常嵌 iframe 的现状对齐）：
 *   - 未配置 frame：只跑主 frame
 *   - frame='*'：跑所有 frame，任一成功即回执（用于不确定游戏在哪个 iframe 时）
 *   - frame 为 URL 子串（如 'index.html'）：只跑 URL 命中的 frame
 *
 * console.log 的输出不需要在这里处理：page.on('console') 已覆盖所有 frame，
 * 有人观看画面/日志时会采集并走 event 通道；这里只回执表达式的返回值。
 */
async function runConfiguredCommand(
  run: RunRecord,
  session: Session,
  deviceIdx: number,
  cmd: DeviceCommand,
  requestId: string,
): Promise<void> {
  // error 只放一句话，诊断信息（frame 列表等）走 details，避免前端工具栏被长串 URL 撑爆。
  const reply = (ok: boolean, text?: string, error?: string, details?: string[]) => {
    bus.emit(commandResultTopic(run.id, deviceIdx), { requestId, ok, text, error, details })
  }

  try {
    const frames = session.page.frames()
    let targets: typeof frames
    if (!cmd.frame) {
      targets = [session.page.mainFrame()]
    } else if (cmd.frame === '*') {
      targets = frames
    } else {
      targets = frames.filter(f => f.url().includes(cmd.frame!))
      if (!targets.length) {
        reply(false, undefined, `未找到游戏 iframe（匹配 "${cmd.frame}"）`, frames.map(f => f.url()))
        return
      }
    }

    const timeoutMs = cmd.timeoutMs ?? 5000
    let lastValue: unknown
    let lastError: unknown
    let succeeded = false
    for (const frame of targets) {
      try {
        // 用 Promise.race 做超时：frame.evaluate 本身没有 per-call timeout 参数
        lastValue = await Promise.race([
          frame.evaluate(cmd.expression),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`命令超时（${timeoutMs}ms）`)), timeoutMs)),
        ])
        succeeded = true
        break
      } catch (err) {
        lastError = err
      }
    }

    if (!succeeded) {
      const raw = (lastError as any)?.message || String(lastError || '命令执行失败')
      const msg = raw.length > 160 ? `${raw.slice(0, 160)}…` : raw
      reply(false, undefined, msg, targets.map(f => f.url()))
      return
    }

    // 返回值序列化：对象转 JSON 字符串，undefined/null 给可展示占位
    let text: string
    if (lastValue === undefined) text = '(无返回值)'
    else if (typeof lastValue === 'string') text = lastValue
    else {
      try { text = JSON.stringify(lastValue) } catch { text = String(lastValue) }
    }
    reply(true, text)
  } catch (err: any) {
    reply(false, undefined, err?.message || String(err))
  }
}

/**
 * 挂载人工接管：监听 WS 指令并转成 drag/touch/keyboard/rotate/network 操作。
 * rotate/network 直接改本设备的 CDP 会话，不影响其它窗口。
 */
/**
 * 用户输入活跃标记：captureScreenshot(3x) 编码一张图要 100~300ms，和 Input.dispatchTouchEvent
 * 共用同一条 CDP session 会被串行阻塞——touchStart/touchEnd 间隔被拉长，游戏就不识别为 tap
 * （表现为弹窗 X 按钮点不动）。因此交互窗口内暂停高清抓帧，改由 screencast 1x 帧兜底画面。
 */
const inputActivity = new Map<string, number>()
// 交互静默期：最后一次输入后多久恢复高清抓帧。取 300ms——足够让 click/touch 序列落地，
// 又不会让画面长时间停滞。过长会导致 Explore 等连续操作场景画面冻结感明显。
const INPUT_QUIET_MS = 300
const inputKey = (runId: string, deviceIdx: number) => `${runId}:${deviceIdx}`
const markInput = (runId: string, deviceIdx: number) => inputActivity.set(inputKey(runId, deviceIdx), Date.now())
const isInputActive = (runId: string, deviceIdx: number) =>
  Date.now() - (inputActivity.get(inputKey(runId, deviceIdx)) || 0) < INPUT_QUIET_MS

/**
 * 每设备一条 CDP 串行队列：把用户输入（drag/tap）和高清抓帧放到同一队列，
 * 保证 touch 序列不会被正在进行的 captureScreenshot 打断（渲染进程被编码占满时，
 * 并发的 Input.dispatchTouchEvent 会被延迟到 touchStart/touchEnd 间隔异常，游戏不识别为 tap）。
 */
const cdpQueues = new Map<string, Promise<void>>()
function enqueueCdp(key: string, task: () => Promise<void>): Promise<void> {
  const prev = cdpQueues.get(key) || Promise.resolve()
  const next = prev.then(task).catch(() => { /* 单条失败不中断后续 */ })
  cdpQueues.set(key, next)
  void next.then(() => { if (cdpQueues.get(key) === next) cdpQueues.delete(key) })
  return next
}

function attachTakeover(run: RunRecord, session: Session, deviceIdx: number, device: DeviceProfile): () => void {
  const deviceHasTouch = device.descriptor.hasTouch
  const topic = takeoverTopic(run.id, deviceIdx)
  const vp = device.descriptor.viewport
  let currentLandscape = false
  let lastGoodUrl: string | null = null
  let rotateQueue: Promise<void> = Promise.resolve()

  // 拖拽状态：pointerId -> 当前坐标。CDP 的每次 touch 事件都要带「全部活动触点」，
  // 所以按 id 维护整张表，而不是只发变化的那个点，否则多指会互相覆盖。
  const activeTouches = new Map<number, { x: number; y: number }>()
  let mouseDragging = false

  /** CDP touchPoints 负载：id 直接用浏览器 pointerId（非负整数），保证多指稳定 */
  const touchPoints = () => Array.from(activeTouches.entries()).map(([id, p]) => ({
    id, x: p.x, y: p.y, radiusX: 2, radiusY: 2, force: 1,
  }))

  /**
   * 拖拽指令串行化：WS 消息可能并发到达，touchStart/Move/End 必须严格按序下发，
   * 否则会出现 move 早于 start 或 end 早于最后一个 move，游戏收不到完整轨迹。
   */
  function enqueueDrag(task: () => Promise<void>) {
    // 与高清抓帧共享 CDP 队列：输入优先且不与 captureScreenshot 并发，避免 touch 序列被打断。
    enqueueCdp(inputKey(run.id, deviceIdx), task)
  }

  /** 起点：触屏登记触点并发 touchStart；非触屏移动鼠标并按下 */
  async function dragStart(pointerId: number, x: number, y: number) {
    markInput(run.id, deviceIdx)
    if (deviceHasTouch) {
      activeTouches.set(pointerId, { x, y })
      await session.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoints() })
    } else {
      // 鼠标只有一个指针：已有按下则忽略新的 start（前端多指时不会重复触发）
      if (mouseDragging) return
      mouseDragging = true
      await session.page.mouse.move(x, y)
      await session.page.mouse.down()
    }
  }

  /** 移动：触屏更新坐标并发 touchMove；非触屏直接 move（保持按下态） */
  async function dragMove(pointerId: number, x: number, y: number) {
    markInput(run.id, deviceIdx)
    if (deviceHasTouch) {
      if (!activeTouches.has(pointerId)) return // 未登记 start 的 move 直接丢弃
      activeTouches.set(pointerId, { x, y })
      await session.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoints() })
    } else {
      if (!mouseDragging) return
      await session.page.mouse.move(x, y)
    }
  }

  /** 抬起：触屏移除触点并发 touchEnd（带剩余触点）；非触屏释放鼠标 */
  async function dragEnd(pointerId: number) {
    markInput(run.id, deviceIdx)
    if (deviceHasTouch) {
      if (!activeTouches.delete(pointerId)) return
      await session.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: touchPoints() })
    } else {
      if (!mouseDragging) return
      mouseDragging = false
      await session.page.mouse.up()
    }
  }

  /** 会话结束/WS 断开时释放所有残留按压，避免页面一直处于按下状态 */
  function releaseDrag() {
    if (deviceHasTouch) {
      for (const id of Array.from(activeTouches.keys())) {
        enqueueDrag(() => dragEnd(id))
      }
    } else if (mouseDragging) {
      enqueueDrag(() => dragEnd(0))
    }
  }

  // ---- 键盘直控：真实 keydown/keyup + 修饰键状态同步 ----
  type Modifiers = { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }
  const NO_MODIFIERS: Modifiers = { ctrl: false, shift: false, alt: false, meta: false }
  /** 服务端持有的修饰键状态，按每个事件的 modifiers 对齐，避免组合键卡住 */
  let heldModifiers: Modifiers = { ...NO_MODIFIERS }
  let keyQueue: Promise<void> = Promise.resolve()

  function enqueueKey(task: () => Promise<void>) {
    keyQueue = keyQueue.then(task).catch(() => { /* 单条失败不中断后续按键 */ })
  }

  /** 把修饰键状态对齐到目标值：该按的按下、该松的松开 */
  async function syncModifiers(target: Modifiers, keyboard: Session['page']['keyboard']) {
    const entries: Array<[keyof Modifiers, string]> = [
      ['ctrl', 'Control'], ['shift', 'Shift'], ['alt', 'Alt'], ['meta', 'Meta'],
    ]
    for (const [name, key] of entries) {
      if (target[name] === heldModifiers[name]) continue
      if (target[name]) await keyboard.down(key)
      else await keyboard.up(key)
    }
    heldModifiers = { ...target }
  }

  /** 修饰键本身已由 syncModifiers 处理，无需再单独 down/up */
  const isModifier = (key: string) => key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta'

  function keyboardDown(key: string, mods: Modifiers) {
    enqueueKey(async () => {
      await syncModifiers(mods, session.page.keyboard)
      if (isModifier(key)) return
      // Playwright 的 down 对已按下的键会自然产生 repeat 事件，无需额外处理
      await session.page.keyboard.down(key)
    })
  }

  function keyboardUp(key: string, mods: Modifiers) {
    enqueueKey(async () => {
      if (!isModifier(key)) await session.page.keyboard.up(key)
      await syncModifiers(mods, session.page.keyboard)
    })
  }

  /** 会话结束/失焦时释放所有修饰键与按住的键，避免设备里「按键卡住」 */
  function releaseKeyboard() {
    enqueueKey(async () => {
      await syncModifiers(NO_MODIFIERS, session.page.keyboard)
    })
  }

  /**
   * 旋转窗口时同时设置 CDP 屏幕方向和视口，并主动通知页面重算布局。
   * 只交换 width/height 时，部分游戏只监听 orientationchange，画面仍保持旧的竖屏布局；
   * 另外抓一帧立刻广播，避免设备墙停留在旋转前的末帧。
   */
  async function applyRotation(landscape: boolean) {
    const width = landscape ? vp.height : vp.width
    const height = landscape ? vp.width : vp.height
    await session.cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      screenWidth: width,
      screenHeight: height,
      deviceScaleFactor: effDpr(device),
      mobile: device.descriptor.isMobile,
      screenOrientation: {
        type: landscape ? 'landscapePrimary' : 'portraitPrimary',
        angle: landscape ? 90 : 0,
      },
    })
    currentLandscape = landscape
    // iframe 内的游戏也要收到 resize/orientationchange；单个 frame 失效不影响整次旋转。
    await Promise.allSettled(session.page.frames().map(frame => frame.evaluate(() => {
      window.dispatchEvent(new Event('resize'))
      window.dispatchEvent(new Event('orientationchange'))
      ;(window.screen.orientation as any)?.dispatchEvent?.(new Event('change'))
    })))
    try {
      const shot = await session.cdp.send('Page.captureScreenshot', {
        format: 'jpeg', quality: STILL_QUALITY, fromSurface: true, captureBeyondViewport: false,
      }) as { data?: string }
      if (shot.data) broadcastFrame(run.id, deviceIdx, Buffer.from(shot.data, 'base64'))
    } catch { /* 末帧刷新失败不影响 CDP 视口已生效 */ }
  }

  function enqueueRotation(landscape: boolean, requestId?: string) {
    const task = rotateQueue.catch(() => {}).then(() => applyRotation(landscape))
      .then(() => {
        if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), { requestId, ok: true })
      })
      .catch((err: unknown) => {
        if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), {
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    rotateQueue = task
    return task
  }

  // 页面导航/跨进程跳转会重置 CDP 覆盖；重新套用最近一次旋转状态。
  // 同时记录最后一个正常页面，供断网后从 Chrome 错误页恢复。
  const onNavigate = (frame: any) => {
    if (frame !== session.page.mainFrame()) return
    const url = frame.url()
    if (url && !url.startsWith('chrome-error://') && url !== 'about:blank') lastGoodUrl = url
    if (currentLandscape) void enqueueRotation(true)
    // 注入脚本在新文档里重新执行、默认未阻断；断线态导航后立即恢复守卫。
    // 用 queueNetworkReapply 串到网络队列后，避免与进行中的切换互相覆盖。
    if (currentNetworkMode === 'offline') queueNetworkReapply()
  }
  session.page.on('framenavigated', onNavigate)

  type NetworkMode = 'normal' | 'weak' | 'offline'
  let currentNetworkMode: NetworkMode = 'normal'
  let networkQueue: Promise<void> = Promise.resolve()
  let weakGlitchTimer: ReturnType<typeof setInterval> | null = null

  function conditionsFor(mode: NetworkMode) {
    const net = device.network
    if (mode === 'offline') {
      return { offline: true, downloadThroughput: -1, uploadThroughput: -1, latency: 0 }
    }
    if (mode === 'weak') {
      // 8kbps / 4kbps / 800ms；不用 packetLoss 字段（不同 Chrome 版本支持不一致），
      // 改为下面的周期性极低吞吐脉冲来模拟“大量丢包”。
      return { offline: false, downloadThroughput: 1000, uploadThroughput: 500, latency: 800 }
    }
    return {
      offline: net.offline,
      downloadThroughput: net.downloadThroughput,
      uploadThroughput: net.uploadThroughput,
      latency: net.latency,
    }
  }

  function stopWeakGlitch() {
    if (weakGlitchTimer) { clearInterval(weakGlitchTimer); weakGlitchTimer = null }
  }

  /**
   * 弱网时每 3.5s 施加一次 600ms 的极低吞吐脉冲（保持 offline:false），
   * 让 WebSocket 游戏也明显卡顿。刻意不使用 offline:true：那会让 Chrome 判定真正断网，
   * 直接跳到 ERR_INTERNET_DISCONNECTED 错误页，且恢复后无法自动回到游戏。
   */
  function startWeakGlitch() {
    stopWeakGlitch()
    weakGlitchTimer = setInterval(() => {
      if (currentNetworkMode !== 'weak') return
      void session.cdp.send('Network.emulateNetworkConditions', {
        offline: false, downloadThroughput: 1, uploadThroughput: 1, latency: 2000,
      })
        .catch(() => {})
        .then(() => {
          setTimeout(() => {
            if (currentNetworkMode !== 'weak') return
            void session.cdp.send('Network.emulateNetworkConditions', conditionsFor('weak')).catch(() => {})
          }, 600)
        })
    }, 3500)
  }

  /**
   * 对所有 frame 施加网络守卫状态。CDP 的 offline 只拦新请求，
   * 已经建立的 WebSocket 必须靠注入脚本主动 close，否则游戏仍能收消息。
   * 页面导航后注入脚本会重置为未阻断，故 framenavigated 时也需重新施加。
   */
  async function applyNetGuard(mode: NetworkMode) {
    const blocked = mode === 'offline'
    await Promise.allSettled(session.page.frames().map(frame => frame.evaluate((b: boolean) => {
      const guard = (window as any).__GT_NET__
      if (!guard) return 0
      return b ? guard.offline() : guard.online()
    }, blocked)))
  }

  /** 从错误页恢复：断线后必重载，弱网后仅在确实停在错误页时重载 */
  async function recoverFromErrorPage(force: boolean) {
    if (!lastGoodUrl) return
    try {
      let needReload = force
      if (!needReload) {
        const url = session.page.url()
        needReload = url.startsWith('chrome-error://')
        if (!needReload) {
          const r = await session.cdp.send('Runtime.evaluate', {
            expression: 'location.href', returnByValue: true,
          }) as { result?: { value?: string } }
          needReload = !!r.result?.value?.startsWith('chrome-error://')
        }
      }
      if (needReload) {
        await session.page.goto(lastGoodUrl, { waitUntil: 'domcontentloaded', timeout: 20000 })
      }
    } catch { /* 页面状态异常时忽略，避免影响回执 */ }
  }

  async function applyNetworkMode(mode: NetworkMode) {
    const previousMode = currentNetworkMode
    currentNetworkMode = mode
    stopWeakGlitch()
    // 弱网时禁用缓存，避免资源命中本地缓存后完全看不出网络限制。
    await session.cdp.send('Network.setCacheDisabled', { cacheDisabled: mode === 'weak' }).catch(() => {})
    await session.cdp.send('Network.emulateNetworkConditions', conditionsFor(mode))
    await applyNetGuard(mode)
    if (mode === 'weak') startWeakGlitch()
    // 断网/极端弱网可能让 Chrome 停在 ERR_INTERNET_DISCONNECTED 错误页；
    // 网络恢复不会自动重试导航，需主动回到最后一个正常页面。
    if (mode === 'normal' && previousMode !== 'normal') {
      void recoverFromErrorPage(previousMode === 'offline')
    }
  }

  /** 导航后重新施加当前网络守卫，排在网络队列末尾避免竞态 */
  function queueNetworkReapply() {
    networkQueue = networkQueue.catch(() => {}).then(() => applyNetGuard(currentNetworkMode)).catch(() => {})
  }

  function enqueueNetworkMode(mode: NetworkMode, requestId?: string) {
    const task = networkQueue.catch(() => {}).then(() => applyNetworkMode(mode))
      .then(() => {
        if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), { requestId, ok: true })
      })
      .catch((err: unknown) => {
        if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), {
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    networkQueue = task
    return task
  }

  /**
   * 用户点「截图」时直接从 CDP 抓一帧高清图并落盘。
   * 不再走前端 canvas.toBlob：那张 canvas 画的本来就是 q88 的 screencast 帧，
   * 再编码一次只会二次损失，且抓到的是显示帧而非浏览器当前真实画面。
   */
  async function captureStill(requestId?: string) {
    try {
      const shot = await session.cdp.send('Page.captureScreenshot', {
        format: 'jpeg', quality: STILL_QUALITY, fromSurface: true, captureBeyondViewport: false,
      }) as { data?: string }
      if (!shot.data) throw new Error('CDP 未返回截图数据')
      const buf = Buffer.from(shot.data, 'base64')
      const key = artifactKey(run.id, deviceIdx, `capture-${Date.now()}.jpg`)
      await putObject(key, buf, 'image/jpeg')
      const dr = run.devices[deviceIdx]
      if (dr) {
        dr.screenshots.push(key)
        saveRun(run)
        emitEvent(run, dr, deviceIdx, {
          ts: Date.now(), level: 'info', type: 'capture', text: `截图已保存：${key}`,
        })
      }
      if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), { requestId, ok: true, key })
    } catch (err: any) {
      if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), {
        requestId, ok: false, error: err?.message || String(err),
      })
    }
  }

  /**
   * 读取设备内选中文本，回传给操作者浏览器写入本地剪贴板。
   * 操作者浏览器与设备 Chrome 是两个独立进程、剪贴板不共享，只能走「读设备选区 → WS 回执 → 前端写剪贴板」。
   * 遍历所有 frame（游戏常嵌在 iframe）：优先当前聚焦的 input/textarea 选中片段，其次 DOM 文本选区。
   * 注意：Cocos 等 canvas 自绘输入框不产生 DOM 选区，此时返回空串，前端会提示无法复制。
   */
  async function copySelection(requestId?: string) {
    try {
      let text = ''
      for (const frame of session.page.frames()) {
        try {
          const got = await frame.evaluate(() => {
            const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
            if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
              const s = el.selectionStart ?? 0
              const e = el.selectionEnd ?? 0
              if (e > s) return el.value.slice(s, e)
            }
            const sel = window.getSelection()
            return sel ? sel.toString() : ''
          })
          if (got) { text = got; break }
        } catch { /* 跨域 frame 无法读取，跳过 */ }
      }
      if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), { requestId, ok: true, text })
    } catch (err: any) {
      if (requestId) bus.emit(takeoverResultTopic(run.id, deviceIdx), {
        requestId, ok: false, error: err?.message || String(err),
      })
    }
  }

  const handler = (msg: WsClientMessage) => {
    if (msg.type !== 'takeover') return
    if (msg.action === 'capture') {
      void captureStill(msg.requestId)
      return
    }
    if (msg.action === 'copy') {
      void copySelection(msg.requestId)
      return
    }
    if (msg.action === 'rotate') {
      void enqueueRotation(!!msg.landscape, msg.requestId)
      return
    }
    if (msg.action === 'network' && msg.mode) {
      void enqueueNetworkMode(msg.mode, msg.requestId)
      return
    }
    if (msg.action === 'dragStart' && msg.pointerId !== undefined && msg.x !== undefined && msg.y !== undefined) {
      enqueueDrag(() => dragStart(msg.pointerId!, msg.x!, msg.y!))
    } else if (msg.action === 'dragMove' && msg.pointerId !== undefined && msg.x !== undefined && msg.y !== undefined) {
      enqueueDrag(() => dragMove(msg.pointerId!, msg.x!, msg.y!))
    } else if (msg.action === 'dragEnd' && msg.pointerId !== undefined) {
      enqueueDrag(() => dragEnd(msg.pointerId!))
    } else if (msg.action === 'keyDown' && msg.key) {
      keyboardDown(msg.key, msg.modifiers ?? NO_MODIFIERS)
    } else if (msg.action === 'keyUp' && msg.key) {
      keyboardUp(msg.key, msg.modifiers ?? NO_MODIFIERS)
    } else if (msg.action === 'keySync' && msg.modifiers) {
      enqueueKey(() => syncModifiers(msg.modifiers!, session.page.keyboard))
    } else if (msg.action === 'insertText' && msg.text) {
      // 粘贴/IME 组字：先聚焦设备内输入框再整体插入，否则焦点在 body 时文本丢失。
      enqueueKey(async () => {
        await focusEditable(session.page)
        await session.page.keyboard.insertText(msg.text!)
      })
    } else if (msg.action === 'tap' && msg.x !== undefined && msg.y !== undefined) {
      markInput(run.id, deviceIdx)
      tapAt(session.page, deviceHasTouch, msg.x, msg.y).catch(() => {})
    } else if (msg.action === 'swipe'
      && msg.fromX !== undefined && msg.fromY !== undefined
      && msg.toX !== undefined && msg.toY !== undefined) {
      // 滑动：用 CDP 触摸序列模拟手指拖动，实现下拉/滚动；非触屏设备退回鼠标拖拽
      void swipeAt(session, deviceHasTouch, msg.fromX, msg.fromY, msg.toX, msg.toY).catch(() => {})
    } else if (msg.action === 'key' && msg.key) {
      const key = msg.key
      // 异步串行：先聚焦输入框，再发送按键。否则页面跳转后焦点在 body，
      // type/press 都打不到新页面的输入框（底部显示已发送、游戏里却没字）。
      void (async () => {
        await focusEditable(session.page)
        // press() 只接受单个键名，传字符串（如注册账号 "hello"）会抛错被吞，
        // 表现为游戏输入框里打字没反应。控制键用 press，普通文本用 type 逐字符输入。
        const isControlKey = /^(Enter|Tab|Backspace|Delete|Escape|Esc|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Space|F\d{1,2}|Control|Shift|Alt|Meta)$/i.test(key)
        if (isControlKey) await session.page.keyboard.press(key)
        else await session.page.keyboard.type(key)
      })().catch(() => {})
    }
  }
  bus.on(topic, handler as any)

  /** 配置命令按钮：客户端只传 commandId，表达式从服务端配置取，防止任意 JS 注入 */
  const cmdTopic = commandTopic(run.id, deviceIdx)
  const cmdHandler = (msg: WsClientMessage) => {
    if (msg.type !== 'run_command' || !msg.requestId) return
    const cmd = findDeviceCommand(msg.commandId)
    if (!cmd) {
      bus.emit(commandResultTopic(run.id, deviceIdx), { requestId: msg.requestId, ok: false, error: `未找到命令配置：${msg.commandId}` })
      return
    }
    void runConfiguredCommand(run, session, deviceIdx, cmd, msg.requestId)
  }
  bus.on(cmdTopic, cmdHandler as any)

  return () => {
    bus.off(topic, handler as any)
    bus.off(cmdTopic, cmdHandler as any)
    session.page.off('framenavigated', onNavigate)
    stopWeakGlitch()
    releaseDrag()
    releaseKeyboard()
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** 根据设备是否支持触控选择点击方式，避免非触屏 context 调 touchscreen 报错 */
async function tapAt(page: Page, hasTouch: boolean, x: number, y: number) {
  if (hasTouch) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
}

/**
 * 模拟手指拖动（下拉/滚动）。触屏设备走 CDP Input.dispatchTouchEvent 序列，
 * 分量逐步移动并带短延时，让页面识别为真实手势而非瞬间跳变；
 * 非触屏设备退回 mouse.down/move/up 拖拽。
 */
async function swipeAt(
  session: Session,
  hasTouch: boolean,
  fromX: number, fromY: number, toX: number, toY: number,
) {
  const STEPS = 12
  const STEP_DELAY = 16 // ms，约 60fps，贴近真实手势节奏
  if (hasTouch) {
    const tp = (x: number, y: number) => [{ x, y, radiusX: 2, radiusY: 2, force: 1 }]
    await session.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(fromX, fromY) })
    for (let i = 1; i <= STEPS; i++) {
      const t = i / STEPS
      await session.cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: tp(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t),
      })
      await sleep(STEP_DELAY)
    }
    await session.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await session.page.mouse.move(fromX, fromY)
    await session.page.mouse.down()
    await session.page.mouse.move(toX, toY, { steps: STEPS })
    await session.page.mouse.up()
  }
}

/**
 * 页面跳转（如点「获取验证码」进入下一页）后，浏览器焦点常落回 body。
 * 此时直接 keyboard.type/press 打不到新页面的输入框，表现为「能发送但游戏里不显示文字」。
 * 发送前遍历所有 frame 找可见输入框并聚焦；若当前焦点已在输入框则不动，避免抢焦点。
 */
async function focusEditable(page: Page): Promise<boolean> {
  const frames = page.frames()

  // 1) 焦点已在某个 frame 的输入框里：什么都不做，避免抢走用户当前输入位置
  for (const frame of frames) {
    try {
      const active = await frame.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el) return false
        const tag = el.tagName.toLowerCase()
        return tag === 'input' || tag === 'textarea' || el.isContentEditable
      }).catch(() => false)
      if (active) return true
    } catch { /* 忽略无法访问的 frame */ }
  }

  // 2) 焦点丢了：从后往前找可见输入框（游戏页常嵌在 iframe 里，主 frame 多是空壳）
  for (const frame of [...frames].reverse()) {
    try {
      const found = await frame.evaluate(() => {
        const candidates = Array.from(
          document.querySelectorAll('input, textarea, [contenteditable="true"]'),
        ) as HTMLElement[]
        const visible = candidates.filter((el) => {
          const input = el as HTMLInputElement
          if (input.disabled || input.readOnly) return false
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) return false
          const s = getComputedStyle(el)
          return s.visibility !== 'hidden' && s.display !== 'none'
        })
        if (!visible.length) return false
        // 同页多个输入框时优先最后一个：跳转后新出现的通常是当前步骤要填的那个
        visible[visible.length - 1]!.focus()
        return true
      }).catch(() => false)
      if (found) return true
    } catch { /* 忽略无法访问的 frame（跨域 iframe 等） */ }
  }
  return false
}

/** runStep 上下文：游戏就绪配置 + 用例顶层超时 */
interface StepContext {
  game: { engine: string; readyCondition?: string }
  defaultTimeout: number
}

/**
 * 探测页面是否就绪：支持 cocos / dom / expression 三种模式。
 * 遍历所有 frame——Cocos 游戏常嵌在 iframe 里，而 addInitScript 会注入每个 frame，
 * 只看主 frame 会永远探测不到 cocos 引擎。任一 frame 满足即视为就绪。
 */
async function probeReady(page: Page, mode: string, expression?: string): Promise<boolean> {
  for (const frame of page.frames()) {
    const ok = await frame.evaluate(({ mode: m, expr }) => {
      const api = (window as any).__GAME_TEST__
      if (m === 'expression') {
        if (!expr) return false
        try { return !!Function(`return (${expr})`)() } catch { return false }
      }
      if (m === 'dom') return !!(api?.domReady && api.domReady())
      // cocos（默认）
      return !!(api?.ready && api.ready())
    }, { mode, expr: expression }).catch(() => false)
    if (ok) return true
  }
  return false
}

/** 跨所有 frame 查找 Cocos 节点，返回节点 + 所在 frame 相对主页面的偏移量 */
async function findNodeAnyFrame(page: Page, path: string): Promise<{ node: any; offsetX: number; offsetY: number } | null> {
  for (const frame of page.frames()) {
    try {
      const node = await frame.evaluate((p) => (window as any).__GAME_TEST__?.findNode?.(p), path).catch(() => null)
      if (!node) continue
      // iframe 内的坐标需叠加其在父页面中的偏移（可能多层嵌套）
      let offsetX = 0
      let offsetY = 0
      let f: any = frame
      while (f && f !== page.mainFrame()) {
        const el = await f.frameElement?.().catch(() => null)
        if (el) {
          const r = await el.boundingBox().catch(() => null)
          if (r) { offsetX += r.x; offsetY += r.y }
        }
        f = f.parentFrame?.() || null
      }
      return { node, offsetX, offsetY }
    } catch { /* 忽略无法访问的 frame */ }
  }
  return null
}

/** 执行 DSL 中的一步 */
async function runStep(
  step: Record<string, any>,
  run: RunRecord,
  dr: DeviceRun,
  deviceIdx: number,
  session: Session,
  recorder: FrameRecorder,
  hasTouch: boolean,
  ctx: StepContext,
) {
  const { page } = session
  const key = Object.keys(step)[0]
  if (!key) return
  const arg = step[key]

  switch (key) {
    case 'waitReady': {
      // 优先级：步骤显式 mode > game.readyCondition > 按引擎自动推断
      const explicitMode = typeof arg === 'string' ? undefined : arg?.mode
      const expression = (typeof arg === 'string' ? undefined : arg?.expression) || ctx.game.readyCondition
      const mode = explicitMode || (expression ? 'expression' : (ctx.game.engine === 'other' ? 'dom' : 'cocos'))
      const timeout = parseDuration(typeof arg === 'string' ? undefined : arg?.timeout, ctx.defaultTimeout)
      const start = Date.now()
      let lastProbe = ''
      while (Date.now() - start < timeout) {
        if (await probeReady(page, mode, expression)) {
          emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'ready', text: `页面就绪（mode=${mode}）` })
          return
        }
        lastProbe = mode
        await sleep(300)
      }
      throw new Error(`waitReady 超时（${timeout}ms，mode=${mode}）：请检查引擎配置/就绪条件，页面可能非 Cocos`)
    }
    case 'waitSelector': {
      // 等待 H5 阶段的元素出现（支持 iframe：frame 填 iframe 的 CSS 选择器）
      const selector = typeof arg === 'string' ? arg : arg?.selector
      if (!selector) throw new Error('waitSelector 缺少 selector')
      const timeout = parseDuration(arg?.timeout, ctx.defaultTimeout)
      const frameSel = arg?.frame
      const loc = frameSel ? page.frameLocator(frameSel).locator(selector) : page.locator(selector)
      await loc.first().waitFor({ state: arg?.state || 'visible', timeout })
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'waitSelector', text: selector })
      return
    }
    case 'clickSelector': {
      // 点击 H5 元素（如 lobby 里的游戏入口），支持 iframe；点击后可用于进入 Cocos 游戏
      const selector = typeof arg === 'string' ? arg : arg?.selector
      if (!selector) throw new Error('clickSelector 缺少 selector')
      const timeout = parseDuration(arg?.timeout, ctx.defaultTimeout)
      const frameSel = arg?.frame
      const loc = frameSel ? page.frameLocator(frameSel).locator(selector) : page.locator(selector)
      await loc.first().click({ timeout })
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'clickSelector', text: selector })
      return
    }
    case 'navigate': {
      // 主动导航到 URL（支持相对路径基于当前页），用于 H5 → 游戏页的页面跳转
      const to = typeof arg === 'string' ? arg : arg?.url
      if (!to) throw new Error('navigate 缺少 url')
      await page.goto(to, { waitUntil: 'domcontentloaded', timeout: parseDuration(arg?.timeout, 60_000) })
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'navigate', text: to })
      return
    }
    case 'screenshot': {
      const name = typeof arg === 'string' ? arg : (arg?.name || 'shot')
      const buf = await page.screenshot({ type: 'jpeg', quality: 70 })
      const keyName = artifactKey(run.id, deviceIdx, `${name}-${Date.now()}.jpg`)
      // 截图走服务端直接上传（Buffer 小，省一次签发往返）
      await putObject(keyName, buf, 'image/jpeg')
      dr.screenshots.push(keyName)
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'screenshot', text: keyName })
      return
    }
    case 'clickNode': {
      const path = typeof arg === 'string' ? arg : arg?.path
      const found = await findNodeAnyFrame(page, path)
      if (!found || found.node.x === undefined) throw new Error(`clickNode 未找到节点或无坐标：${path}`)
      await tapAt(page, hasTouch, found.node.x + found.offsetX, found.node.y + found.offsetY)
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'clickNode', text: path })
      return
    }
    case 'clickPoint': {
      const vp = page.viewportSize() || { width: 1280, height: 720 }
      const x = arg.unit === 'ratio' ? arg.x * vp.width : arg.x
      const y = arg.unit === 'ratio' ? arg.y * vp.height : arg.y
      await tapAt(page, hasTouch, x, y)
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'clickPoint', text: `${x},${y}` })
      return
    }
    case 'wait': {
      await sleep(parseDuration(typeof arg === 'string' ? arg : arg?.ms, 1000))
      return
    }
    case 'manual': {
      // 人工接管阶段：时间完全由用户掌控，不受用例顶层 timeout 约束。
      // runner 在这里挂起，直到用户在设备墙点「结束」（WS finish → publishFinish）。
      const prompt = typeof arg === 'string' ? arg : arg?.prompt
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'info', type: 'manual',
        text: prompt || '进入人工接管：请在设备墙操作游戏，完成后点「结束」',
      })
      await waitFinish(run.id, deviceIdx)
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'manual', text: '人工测试已结束，继续后续步骤' })
      return
    }
    case 'assert': {
      if (arg.nodeVisible) {
        const found = await findNodeAnyFrame(page, arg.nodeVisible)
        if (!found || !found.node.active) throw new Error(`assert 节点不可见：${arg.nodeVisible}`)
      }
      if (arg.noPageError) {
        const errs = dr.events.filter(e => e.type === 'pageerror')
        if (errs.length) throw new Error(`assert 存在 pageerror：${errs[0]?.text || ''}`)
      }
      if (arg.fps?.p5) {
        const min = Number(String(arg.fps.p5).replace(/[^0-9.]/g, ''))
        const fps = await page.evaluate(() => (window as any).__GAME_TEST__?.fps || [])
        const p5 = percentile(fps, 5)
        dr.fpsP5 = p5
        if (p5 < min) throw new Error(`assert FPS p5=${p5} 低于 ${min}`)
      }
      return
    }
    case 'collectPerf': {
      const duration = parseDuration(arg?.duration, 10_000)
      await sleep(duration)
      const fps = await page.evaluate(() => (window as any).__GAME_TEST__?.fps || [])
      dr.fpsP5 = percentile(fps, 5)
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'perf', text: `fps_p5=${dr.fpsP5}` })
      return
    }
    case 'ai': {
      throw new Error('AI 用例属于 Phase 1b，本版未启用')
    }
    default:
      emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'warn', type: 'dsl', text: `未知步骤 ${key}，已跳过` })
  }
}

function parseDuration(v: any, fallback: number): number {
  if (typeof v === 'number') return v
  if (typeof v !== 'string') return fallback
  const m = v.match(/^([\d.]+)\s*(ms|s)?$/)
  if (!m) return fallback
  const n = parseFloat(m[1] ?? '0')
  return m[2] === 's' ? n * 1000 : n
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const arr = [...values].sort((a, b) => a - b)
  const i = Math.max(0, Math.ceil((p / 100) * arr.length) - 1)
  return arr[i] ?? 0
}

/** 执行单设备运行（由内存队列调度，每个占 1 个槽） */
export async function executeDeviceRun(
  runId: string,
  deviceIdx: number,
  device: DeviceProfile,
): Promise<void> {
  const run = getRun(runId)
  if (!run) return
  const dr = run.devices[deviceIdx]
  if (!dr) return
  dr.status = 'running'
  dr.startedAt = Date.now()
  // 整体运行状态：首个设备开跑时 queued → running，前端据此启用交互（active）
  if (run.status === 'queued') {
    run.status = 'running'
    run.startedAt = run.startedAt || Date.now()
  }
  // 锁定设备画像快照：运行详情要按这个真实尺寸展示，而不是 UI 固定格子
  dr.deviceId = device.id
  dr.category = device.category
  dr.viewport = { ...device.descriptor.viewport }
  dr.deviceScaleFactor = effDpr(device)
  bus.emit(statusTopic(runId), { runId, deviceIdx, status: 'running' })
  saveRun(run)

  let session: Session | null = null
  let recorder: FrameRecorder | null = null
  let detachTakeover: (() => void) | null = null
  let watchdog: ReturnType<typeof setInterval> | null = null
  // 高清抓帧的兜底定时器与交互恢复定时器要在 finally 里清理，故声明在 try 外
  let hiResTimer: ReturnType<typeof setInterval> | null = null
  let afterInputTimer: ReturnType<typeof setTimeout> | null = null
  // 空闲降帧的定时器与监听器要在 finally 里清理，故声明在 try 外
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let onViewers: ((p: { runId: string; deviceIdx: number; count: number }) => void) | null = null

  try {
    const game = getGamesForUser(run.ownerId).find(g => g.id === run.gameId)
    const testCase = getCasesForUser(run.ownerId).find(c => c.id === run.caseId)
    if (!game || !testCase) throw new Error('游戏或用例不存在')

    session = await openSession(device, deviceIdx)
    recorder = new FrameRecorder(runId, deviceIdx, (e) => emitEvent(run, dr, deviceIdx, e), !!cfg.recordingEnabled)
    detachTakeover = attachTakeover(run, session, deviceIdx, device)

    // screencast：一路给设备墙，一路给录屏，逐帧 Ack。
    // 帧策略随观看者数量变化：
    //   有人观看 -> 全速（everyNthFrame=2）
    //   无人观看 + 录制开启 -> 稀疏帧，保住 MP4 证据
    //   无人观看 + 未录制 -> 完全停流；末帧缓存仍在，回来立刻能显示，不会黑屏
    const IDLE_GRACE_MS = 15_000
    const SPARSE_NTH = 12
    const recording = !!cfg.recordingEnabled
    let frameMode: 'active' | 'sparse' | 'paused' = 'active'
    let streamStarted = false
    let viewers = viewerCount(runId, deviceIdx)
    let lastFrameAt = Date.now()
    let frameCount = 0
    let restarting = false
    let sessionDead = false
    // 高清观看帧：screencast 只给 1x CSS 帧（DPR=3 时仍 402px 宽），显示到格子会糊。
    // 有人观看时用 captureScreenshot 抓物理像素帧（3x）走前台；screencast 帧只喂录屏，
    // 不再广播给前端，避免 1x/3x 交替导致 canvas 反复 resize 闪烁。
    const HIRES_ENABLED = !!cfg.hiResView
    const HIRES_INTERVAL = Math.max(100, 1000 / (Number(cfg.hiResFps) || 8))
    let hiResBusy = false
    let hiResFrames = 0
    let lastScreencastHash = 0 // 上一次 screencast 帧指纹，用于识别画面变化
    let lastHiResAt = 0 // 上次高清抓帧时间，节流用（screencast 高帧率时不追赶）
    // 兜底心跳：即使 screencast 因页面完全静止不推帧，也按低频抓一次，
    // 保证首帧可达、交互结束能恢复。真正的画面变化由 screencast 回调即时触发。
    const HIRES_FALLBACK_INTERVAL = Math.max(1000, HIRES_INTERVAL * 5)
    // 会话一旦被关闭（容器重启 / OOM / Browserless 超时），CDP 对象就永久失效。
    // 此时必须停掉看门狗，否则会像下面日志那样每 6 秒对死会话重试一次，刷屏且掩盖真实错误。
    const markDead = (reason: string) => {
      if (sessionDead || dr.status !== 'running') return
      sessionDead = true
      if (watchdog) { clearInterval(watchdog); watchdog = null }
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'error', type: 'run_error',
        text: `浏览器会话已关闭：${reason}`,
      })
      console.error(`[screencast] 会话已关闭 run=${runId} idx=${deviceIdx}: ${reason}`)
    }
    // finally 里正常关闭 context/browser 时 dr.status 已不是 running，不会误报。
    session.browser.on('disconnected', () => markDead('浏览器连接断开（Browserless 容器可能重启或 OOM）'))
    session.context.on('close', () => markDead('页面上下文关闭'))
    session.page.on('close', () => markDead('页面关闭'))
    const startFrameStream = (everyNthFrame: number) =>
      session!.cdp.send('Page.startScreencast', { format: 'jpeg', quality: SCREENCAST_QUALITY, everyNthFrame })
    session.cdp.on('Page.screencastFrame', (payload: any) => {
      const frame = Buffer.from(payload.data, 'base64')
      lastFrameAt = Date.now()
      frameCount++
      // 录屏始终用 screencast 帧（连续、尺寸稳定），保证 mp4 质量。
      //
      // 前台帧源策略：
      //  - 非高清模式：screencast 帧直接广播。
      //  - 高清模式空闲：不广播 screencast，只由 captureScreenshot 高清帧驱动前台，
      //    避免 1x/2x 交替导致文字闪烁。
      //  - 高清模式交互中：高清抓帧会让路给输入，此时必须临时广播 screencast 帧，
      //    否则拖动/滚动的 300ms 静默期内画面完全冻结，表现为上下滑动卡顿。
      //    交互期间不会抓高清帧，所以不存在两种清晰度交替；松手后补抓一帧即刻恢复清晰。
      const inputActive = HIRES_ENABLED && isInputActive(run.id, deviceIdx)
      recorder?.push(frame, !HIRES_ENABLED || inputActive)
      // 变化驱动：screencast 只在画面实际变化时推帧（静止页面 Chrome 不发帧）。
      // 用它当"变化信号"即时触发高清抓帧，避免无脑定时盲抓：
      //  - 画面静止 → 没有 screencast 帧 → 不抓、不传、不重绘（省算力 + 无闪烁）
      //  - 画面变化 → 立刻抓一帧 2x 推前台
      if (HIRES_ENABLED && frameMode === 'active' && !sessionDead) {
        const h = frameHash(frame)
        if (h !== lastScreencastHash) {
          lastScreencastHash = h
          // 交互期间不抓（避免编码阻塞输入），交给交互结束后的补抓 + 兜底心跳
          if (!isInputActive(run.id, deviceIdx)) void captureHiResFrame()
        }
      }
      session?.cdp.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => {})
    })

    /**
     * 抓一帧设备物理像素图（受 DPR 上限约束，默认 2x）推给前台。
     * 用忙标记防止上一帧还在编码时叠加下一次请求，10 路并发时尤其重要。
     * 交互窗口内跳过抓帧：画面冻结在末帧（静止不闪），输入走 CDP 串行队列不被编码阻塞；
     * 静默期结束自动恢复。单一高清帧源，不再混入 screencast 1x 帧，杜绝清晰度跳变闪烁。
     */
    const captureHiResFrame = async (force = false) => {
      if (hiResBusy || sessionDead || !session || frameMode === 'paused') return
      // 节流：变化驱动可能是高帧率 screencast 连发，按 HIRES_INTERVAL 限制抓帧频率，避免 CDP 追赶。
      // force=true 用于交互结束后立即补一帧，跳过节流但不跳过"交互中"保护。
      const now = Date.now()
      if (!force && now - lastHiResAt < HIRES_INTERVAL) return
      if (isInputActive(run.id, deviceIdx)) {
        // 交互期间让路（编码会阻塞输入）。安排静默期后补抓一帧，避免画面停在旧帧。
        if (!afterInputTimer) {
          afterInputTimer = setTimeout(() => {
            afterInputTimer = null
            void captureHiResFrame(true)
          }, INPUT_QUIET_MS + 50)
        }
        return
      }
      lastHiResAt = now
      hiResBusy = true
      const activeCdp = session.cdp
      // 与输入共享队列：排队期间若来了点击，isInputActive 会变 true，轮到抓帧时二次校验跳过。
      void enqueueCdp(inputKey(run.id, deviceIdx), async () => {
        try {
          // 排队期间若来了点击/策略切换，轮到抓帧时跳过（finally 仍会重置忙标记）
          if (isInputActive(run.id, deviceIdx) || sessionDead || frameMode === 'paused') return
          const shot = await activeCdp.send('Page.captureScreenshot', {
            format: 'jpeg', quality: SCREENCAST_QUALITY, fromSurface: true, captureBeyondViewport: false,
          }) as { data?: string }
          if (shot.data && !sessionDead) {
            // 不做帧指纹去重：游戏画面持续变化，去重几乎不命中、收益趋近于零，
            // 且采样 hash 可能把小元素变化误判为静止而跳过该刷的帧。
            // 抓到的高清帧一律广播；末帧缓存也随之更新，新订阅者立刻拿到当前画面。
            broadcastFrame(run.id, deviceIdx, Buffer.from(shot.data, 'base64'))
            hiResFrames++
            lastFrameAt = Date.now()
          }
        } catch (e: any) {
          // captureScreenshot 在页面导航瞬间可能失败，忽略；下一轮会重试
        } finally {
          hiResBusy = false
        }
      }).catch(() => { hiResBusy = false })
    }

    /**
     * 高清抓帧兜底心跳：只在有人观看（active）时运行。
     * 画面变化由 screencast 回调即时触发（真正的增量来源），这里只低频兜底，
     * 防止页面完全静止不发 screencast 帧时首帧缺失或交互后画面停滞。
     */
    const syncHiResTimer = () => {
      const want = HIRES_ENABLED && frameMode === 'active' && !sessionDead
      if (want && !hiResTimer) {
        void captureHiResFrame(true)
        hiResTimer = setInterval(() => void captureHiResFrame(), HIRES_FALLBACK_INTERVAL)
      } else if (!want && hiResTimer) {
        clearInterval(hiResTimer)
        hiResTimer = null
      }
    }

    // everyNthFrame 只能在 startScreencast 时指定，切换档位必须先 stop 再 start。
    // 串行化切换：两个订阅事件接连到达时，后一次总按最新的 viewers 重算，避免交错后停在错误档位。
    let switchChain: Promise<void> = Promise.resolve()
    const applyFrameMode = (): Promise<void> => {
      switchChain = switchChain.then(async () => {
        if (sessionDead || !session) return
        const desired: typeof frameMode = viewers > 0 ? 'active' : (recording ? 'sparse' : 'paused')
        if (desired === frameMode && streamStarted === (desired !== 'paused')) return
        frameMode = desired
        if (streamStarted) {
          await session!.cdp.send('Page.stopScreencast').catch(() => {})
          streamStarted = false
        }
        if (desired !== 'paused') {
          await startFrameStream(desired === 'active' ? 2 : SPARSE_NTH)
          streamStarted = true
        }
        lastFrameAt = Date.now()
        restarting = false
        // 前景切到实时时启动 3x 抓帧；切到稀疏/暂停时停掉，避免无人观看还烧 CPU
        syncHiResTimer()
        emitEvent(run, dr, deviceIdx, {
          ts: Date.now(), level: 'info', type: 'frame_mode',
          // 用生效 DPR 而非硬编码 3x：hiResDprCap=2 时实际抓的是 2x，
          // 旧文案会让人以为前台跑在 3x，和配置/实测日志对不上。
          text: `帧策略：${desired === 'active' ? (HIRES_ENABLED ? `实时 ${effDpr(device)}x 高清（有观看者）` : '实时（有观看者）') : desired === 'sparse' ? '稀疏（无观看者，保留录屏）' : '暂停（无观看者且未录制）'}`,
        })
      }).catch((e: any) => {
        console.error(`[screencast] 切换帧策略失败 run=${runId} idx=${deviceIdx}: ${e?.message || e}`)
      })
      return switchChain
    }

    // 无人观看留 15s 宽限：切走标签页 / 刷新会有几秒空窗，避免反复 stop/start。
    const scheduleIdle = () => {
      if (idleTimer) clearTimeout(idleTimer)
      if (viewers > 0 || frameMode === 'paused') return
      idleTimer = setTimeout(() => {
        idleTimer = null
        void applyFrameMode()
      }, IDLE_GRACE_MS)
    }
    const handleViewers = (p: { runId: string; deviceIdx: number; count: number }) => {
      viewers = p.count
      if (p.count > 0 && idleTimer) { clearTimeout(idleTimer); idleTimer = null }
      if (p.count === 0) { scheduleIdle(); return }
      void applyFrameMode()
    }
    onViewers = handleViewers
    bus.on(viewerTopic(runId, deviceIdx), handleViewers)

    await startFrameStream(2)
    streamStarted = true
    lastFrameAt = Date.now()
    // 初始就有人观看时（设备墙已打开），frameMode 已是 active 但 applyFrameMode 的
    // 早退条件不会执行，这里显式启动高清抓帧。
    syncHiResTimer()
    if (viewers === 0) scheduleIdle()

    // 看门狗：页面导航 / 渲染卡顿时 CDP 会停止发帧且不自愈，帧停滞就重发 startScreencast。
    // 停流状态是主动行为，必须跳过，否则每 6 秒会把已暂停的流重新拉起。
    watchdog = setInterval(() => {
      if (sessionDead || restarting || frameMode === 'paused' || !streamStarted) return
      const idle = Date.now() - lastFrameAt
      if (idle < (frameMode === 'sparse' ? 12_000 : 6_000)) return
      restarting = true
      console.warn(`[screencast] run=${runId} idx=${deviceIdx} 帧停滞 ${idle}ms（累计 ${frameCount} 帧，${frameMode}），尝试重启帧流`)
      void startFrameStream(frameMode === 'active' ? 2 : SPARSE_NTH).catch((e: any) => {
        const msg = e?.message || String(e)
        if (/has been closed|Target closed|disconnected/i.test(msg)) markDead(msg)
        else console.error(`[screencast] 重启帧流失败 run=${runId} idx=${deviceIdx}: ${msg}`)
      }).finally(() => {
        restarting = false
        if (!sessionDead) lastFrameAt = Date.now()
      })
    }, 3000)

    attachCollectors(run, dr, deviceIdx, session.page)
    await session.page.goto(game.url, { waitUntil: 'domcontentloaded', timeout: 60_000 })

    // 实测浏览器视口：确认 newContext 的 viewport/DPR 真的生效（页面自身 viewport meta 也会在此暴露）
    const actual = await session.page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio,
    }))
    dr.actualViewport = actual
    const configured = device.descriptor.viewport
    const capped = effDpr(device)
    const capNote = capped < (device.descriptor.deviceScaleFactor || 1) ? `（DPR 上限 ${capped}x）` : ''
    emitEvent(run, dr, deviceIdx, {
      ts: Date.now(), level: 'info', type: 'viewport',
      text: `配置 ${configured.width}×${configured.height} @${capped}x${capNote} ｜ 实测 ${actual.width}×${actual.height} @${actual.dpr}x`,
    })

    const doc = parseYaml(testCase.yaml) as { timeout?: string | number; steps?: Record<string, any>[] }
    const ctx: StepContext = {
      game: { engine: game.engine, readyCondition: game.readyCondition },
      defaultTimeout: parseDuration(doc.timeout, 60_000),
    }
    for (const step of doc.steps || []) {
      await runStep(step, run, dr, deviceIdx, session, recorder, device.descriptor.hasTouch, ctx)
    }

    const videoKey = await recorder.finish(artifactKey(runId, deviceIdx, 'video.mp4'))
    if (videoKey) dr.videoKey = videoKey
    dr.status = 'ok'
    if (HIRES_ENABLED && hiResFrames > 0) {
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'info', type: 'info',
        text: `高清画面：推送 ${hiResFrames} 帧图像（变化驱动抓帧，抓到即推）`,
      })
    }
    emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'done', text: '设备运行完成' })
  } catch (err: any) {
    dr.status = 'failed'
    dr.error = err?.message || String(err)
    emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'error', type: 'run_error', text: dr.error || '未知错误' })
    recorder?.abort()
  } finally {
    if (hiResTimer) { clearInterval(hiResTimer); hiResTimer = null }
    if (afterInputTimer) { clearTimeout(afterInputTimer); afterInputTimer = null }
    if (watchdog) clearInterval(watchdog)
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
    if (onViewers) { bus.off(viewerTopic(runId, deviceIdx), onViewers); onViewers = null }
    clearViewers(runId, deviceIdx)
    // 完整 console 日志落盘 RustFS（JSONL）。采集到的全部日志都在这里，
    // 而 dr.events 只留少量系统事件，两者互不挤占。
    try {
      const logs = takeConsoleAll(runId, deviceIdx)
      if (logs.length) {
        const key = artifactKey(runId, deviceIdx, 'console.jsonl')
        await putObject(key, toJsonl(logs), 'application/x-ndjson')
        dr.consoleLogKey = key
      }
    } catch { /* 日志落盘失败不影响运行结果 */ }
    clearConsole(runId, deviceIdx)
    clearConsoleViewers(runId, deviceIdx)
    detachTakeover?.()
    await session?.cdp.detach().catch(() => {})
    await session?.context.close().catch(() => {})
    await session?.browser.close().catch(() => {})
    dr.finishedAt = Date.now()
    bus.emit(statusTopic(runId), { runId, deviceIdx, status: dr.status })
    saveRun(run)
  }
}
