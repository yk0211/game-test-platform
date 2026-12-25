import type { Page } from 'playwright-core'
import type { Session } from './run-session'
import { parse as parseYaml } from 'yaml'
import { COCOS_BRIDGE_SOURCE } from './cocos-bridge'
import { NET_GUARD_SOURCE } from './net-guard'
import { CANVAS_FRAME_SOURCE } from './canvas-frame'
import { POINTER_PASSTHROUGH_SOURCE } from './pointer-passthrough'
import { FrameRecorder } from './recorder'
import { broadcastFrame, broadcastFrameBase, frameHash } from './frame-cache'
import { installSharedHttpCache } from './http-cache'
import { acquireBrowserContext, onBrowserFailure } from './browser-pool'
import { bus, emitTopic, onTopic, offTopic, eventTopic, statusTopic, rotationTopic, takeoverTopic, takeoverResultTopic, commandTopic, commandResultTopic, viewerTopic, viewerCount, consoleViewerCount, setNetLatency, setFrameGeom } from './bus'
import { pushConsole } from './console-buffer'
import { findDeviceCommand, type DeviceCommand } from './device-commands'
import { findBusinessAction } from './business-actions'
import { waitFinish } from './finish-signal'
import { getGamesForUser, getCasesForUser, getRunInternal, saveRun } from './store'
import { artifactKey, putObject } from './s3'
import { RunScope } from './run-scope'
import type { BusinessAction, DeviceProfile, DeviceRun, FrameGeom, RunEvent, RunRecord, RunVariables, WsClientMessage } from '#shared/types'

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

/**
 * 实时帧 DPR：设备模拟和静态截图仍用 effDpr，只有推流帧按此上限降采样。
 * 0/未配置表示不额外限制，保持原行为。
 */
function frameDpr(device: DeviceProfile): number {
  const full = effDpr(device)
  const cap = Number(cfg.frameDprCap) || 0
  return cap > 0 ? Math.min(full, cap) : full
}

/**
 * 统一帧源：Page.captureScreenshot。
 * screencast 只输出 1x CSS 帧（DPR=3 时仍 402px 宽），拿不到真 3x 物理像素；
 * captureScreenshot 按 surface 的 DPR 出图。实时帧用 JPEG：实测 3x 单帧
 * JPEG 编码约 60ms、PNG 无损约 270ms，后者只用于低频截图/录屏归档。
 */
const FRAME_FORMAT = (cfg.frameFormat || 'jpeg') as 'jpeg' | 'webp'
const FRAME_QUALITY = Number(cfg.frameQuality) || 78
/** fromSurface：false 走页面视图抓帧（多 Context 下不会抓到白帧）；true 走合成器 surface */
const FRAME_FROM_SURFACE = cfg.frameFromSurface === true || String(cfg.frameFromSurface) === 'true'
/**
 * 实时帧抓帧源：
 * - canvas：页内对游戏主 canvas 调 toDataURL 取 JPEG（绕开 captureScreenshot 的合成器同步/拷贝，快得多）
 * - screenshot：CDP Page.captureScreenshot（DOM 覆盖层页面或 canvas 不可用时的兜底）
 * 默认 canvas；canvas 取帧连续失败会自动回退 screenshot 并输出事件。
 */
const FRAME_SOURCE = String(cfg.frameSource || 'canvas').toLowerCase() === 'screenshot' ? 'screenshot' : 'canvas'
/** 有人观看 / 无人观看但需录屏时的抓帧频率 */
const FRAME_FPS = Math.max(1, Number(cfg.frameFps) || 4)
const SPARSE_FPS = Math.max(1, Number(cfg.sparseFps) || 2)
/** 自适应上限：画面持续变化时可升到该帧率；实际仍受单帧编码耗时限制 */
const MAX_FRAME_FPS = Math.max(FRAME_FPS, Number(cfg.maxFrameFps) || 12)
/**
 * 有人观看（active）时画面静止的保底帧率（NUXT_ACTIVE_MIN_FPS）：
 * 原下限 SPARSE_FPS=2fps 意味着画面每 500ms 才被看一次，游戏自动播放的短特效
 * （开局倒计时、飞刀/发射物、发牌动画等 100~300ms）开头半段会整段落在采样盲区。
 * 无人观看（sparse，仅供录屏）仍用 SPARSE_FPS 省资源。
 */
const ACTIVE_MIN_FPS = Math.max(SPARSE_FPS, Number((cfg as any).activeMinFps) || 8)
/**
 * 页内 canvas 取帧的帧率上限（NUXT_CANVAS_MAX_FPS）：
 * toBlob 编码已在后台线程，但每帧仍有快照拷贝 + base64 序列化/回传，给游戏线程留余量。
 */
const CANVAS_MAX_FPS = Math.max(1, Number((cfg as any).canvasMaxFps) || 30)
/** canvas 取帧在途上限（NUXT_CANVAS_INFLIGHT）：toBlob 已异步编码，双并发可把单路 ~30fps 提到 ~45fps */
const CANVAS_INFLIGHT = Math.min(4, Math.max(1, Number((cfg as any).canvasInflight) || 1))
/**
 * 底图刷新间隔 ms（NUXT_BASE_REFRESH_MS）：canvas 实时帧只含游戏 iframe 主画布，
 * 主页面顶部导航/弹窗/余额等 DOM 不在帧里；低频抓一张整屏 JPEG 当底图，前端铺底图再贴 canvas。
 * 点击/输入后立即补刷，静止时按该间隔兜底刷新（内容没变不重复广播）。
 */
const BASE_REFRESH_MS = Math.max(300, Number((cfg as any).baseRefreshMs) || 1000)
const BASE_QUALITY = Math.max(30, Math.min(90, Number((cfg as any).baseQuality) || 70))
/** 主页面 DOM 覆盖层检测轮询间隔 ms */
const OVERLAY_POLL_MS = 250

/** 从 Chrome 池租用一个隔离 Context，并按设备画像做模拟。 */
async function openSession(device: DeviceProfile, deviceIdx = 0, runId = ''): Promise<Session> {
  const lease = await acquireBrowserContext({
    viewport: device.descriptor.viewport,
    deviceScaleFactor: effDpr(device),
    isMobile: device.descriptor.isMobile,
    hasTouch: device.descriptor.hasTouch,
    userAgent: device.descriptor.userAgent,
  })
  const { context, endpoint } = lease
  try {
    await context.addInitScript({ content: COCOS_BRIDGE_SOURCE })
    // 网络守卫：包装 WebSocket，使“断线”能关闭已建立的长连接（CDP offline 拦不住存量连接）
    await context.addInitScript({ content: NET_GUARD_SOURCE })
    // 页内 canvas 取帧：注入主 canvas 选择 + toDataURL 辅助函数（并强制 preserveDrawingBuffer）
    if (FRAME_SOURCE === 'canvas') await context.addInitScript({ content: CANVAS_FRAME_SOURCE })
    // 装饰层点击穿透：活动页 lottie 光效/引导手指 svg 会盖住按钮吞掉触摸，
    // 仅在开启时注入（默认开；NUXT_DECORATIVE_PASSTHROUGH=0 关闭）
    if (String((cfg as any).decorativePassthrough ?? '1') !== '0') {
      await context.addInitScript({ content: POINTER_PASSTHROUGH_SOURCE })
    }
    const page = await context.newPage()
    // 跨 Context 共享静态资源缓存：安装后本 Context 的静态 GET 由缓存统一接管，
    // 缓存的命中/去重/完整性校验/淘汰等细节全部封装在 installSharedHttpCache 内。
    await installSharedHttpCache(context)
    // 业务动作的原生输入通道：页面脚本里 JS 模拟的 input 事件对带格式的 React 表单不可靠，
    // 这里把 fill 交回 Playwright 在 Node 侧用 locator.fill()（走 CDP 真实输入）执行。
    await context.exposeBinding('__gtFill', async (source, selector: string, value: string) => {
      try {
        const loc = source.frame.locator(selector).first()
        // fill 一次性写入并派发完整 input 事件；逐字符 pressSequentially 在受控/OTP 组件上
        // 会被重渲染打断（表现为只录入 3~4 位），因此这里用 fill 并读回校验。
        await loc.fill(value, { timeout: 8000 })
        const actual = await loc.inputValue()
        if (actual === value) return true
        // 值不完整（组件格式化/延迟渲染）：再 fill 一次并短暂等待后复查
        await loc.fill('', { timeout: 8000 })
        await loc.fill(value, { timeout: 8000 })
        await new Promise(r => setTimeout(r, 200))
        return (await loc.inputValue()) === value
      } catch {
        return false
      }
    })
    // 原生按键：业务动作可在输入框里触发 Enter 等键，走 Playwright 真实键盘事件
    await context.exposeBinding('__gtPress', async (source, selector: string, key: string) => {
      try {
        await source.frame.locator(selector).first().press(key, { timeout: 8000 })
        return true
      } catch {
        return false
      }
    })
    const cdp = await context.newCDPSession(page)
    // 截图走独立会话：同 target 上第二条 CDP 通道，避免 Page.captureScreenshot 的编码
    // 与 Input.dispatchTouchEvent 在同一条 session 上串行排队（表现为点击/拖拽延迟）。
    const captureCdp = await context.newCDPSession(page)
    // 录屏走第三条会话：无损 PNG 抓帧与实时 JPEG 帧流分开，互不阻塞
    const recordCdp = await context.newCDPSession(page)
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
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: device.network.offline,
      downloadThroughput: device.network.downloadThroughput,
      uploadThroughput: device.network.uploadThroughput,
      latency: device.network.latency,
    })
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: device.cpuThrottle })
    console.log(`[session] created endpoint=${endpoint} run=${runId} idx=${deviceIdx}`)
    return {
      context, page, cdp, captureCdp, recordCdp, endpoint,
      release: lease.release,
      onFatal: listener => onBrowserFailure(endpoint, listener),
    }
  } catch (err) {
    await lease.release()
    throw err
  }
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
 * 输入保护分档：
 * - touch：touchStart/touchEnd 这类短手势
 * - drag：持续滑动
 * - key/IME：离散输入
 * 三档的保护时长统一由 NUXT_INPUT_QUIET_MS 控制，默认 0（不静默）。
 * 历史上抓帧会阻塞输入队列，所以抬手/点击后要静默 120~150ms 才抓下一帧；现在 canvas 抓帧
 * 是异步 evaluate + Worker 编码，不占输入队列，这段静默只会让「滑动残影 / 切割粒子 /
 * 飞刀轨迹」这类 100~300ms 的短特效整段错过，因此默认取消；需要回退旧行为时可调大该配置。
 */
type InputKind = 'touch' | 'drag' | 'key'
const inputActivity = new Map<string, { at: number; quiet: number; kind: InputKind }>()
const INPUT_QUIET_MS = Math.max(0, Number((cfg as any).inputQuietMs) || 0)
const TOUCH_QUIET_MS = INPUT_QUIET_MS
const KEY_QUIET_MS = INPUT_QUIET_MS

/** 每设备一条输入串行队列的 key：只保证 drag 的 start/move/end 顺序，不再混入截图。 */
const inputKey = (runId: string, deviceIdx: number) => `${runId}:${deviceIdx}`
const markInput = (runId: string, deviceIdx: number, kind: InputKind) => {
  const quiet = kind === 'touch' ? TOUCH_QUIET_MS : kind === 'key' ? KEY_QUIET_MS : 0
  inputActivity.set(inputKey(runId, deviceIdx), { at: Date.now(), quiet, kind })
}
/** 是否处于禁止抓帧窗口；持续 drag 不在此列，由手势帧率与 captureMs 自行限速 */
const isInputActive = (runId: string, deviceIdx: number) => {
  const v = inputActivity.get(inputKey(runId, deviceIdx))
  return !!v && v.kind !== 'drag' && Date.now() - v.at < v.quiet
}

/** 输入后请求尽快补一帧的回调（由帧循环注册），避免打字时画面停在上一个抓帧周期 */
const inputFrameKickers = new Map<string, () => void>()
/** 持续滑动时把帧率抬到手势档并安排下一帧（由帧循环注册） */
const gestureFrameKickers = new Map<string, () => void>()
/** 输入后补刷整屏底图的回调（由帧循环注册）：点击可能触发主页面 DOM 弹窗/余额变化 */
const baseRefreshKickers = new Map<string, (delayMs?: number) => void>()

function attachTakeover(run: RunRecord, session: Session, deviceIdx: number, device: DeviceProfile): () => void {
  const deviceHasTouch = device.descriptor.hasTouch
  const topic = takeoverTopic(run.id, deviceIdx)
  const vp = device.descriptor.viewport
  const dr = run.devices[deviceIdx]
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

  /** 输入下发异常播报（原来 catch 里静默吞掉，CDP 拒收输入时外面完全看不出来） */
  let lastInputErrorAt = 0
  const reportInputError = (where: string, e: any) => {
    const now = Date.now()
    if (now - lastInputErrorAt < 3000) return
    lastInputErrorAt = now
    emitEvent(run, dr, deviceIdx, {
      ts: now, level: 'warn', type: 'input_error',
      text: `输入下发失败（${where}）：${String((e && e.message) || e)}`,
    })
  }

  // 点击落点探测：确认点击坐标最上层元素是不是 canvas、有没有 DOM 覆盖层
  // （canvas 抓帧只广播 canvas 像素，DOM 覆盖层不会出现在画面里却会吃掉点击，看起来就是「按钮点不动」）
  // 同时读取每个 frame 的输入事件计数（判断 CDP 触摸是否送达该 frame、click 是否被合成），
  // 并在 350ms 后对比 DOM 快照（判断点击是否引发了 canvas 看不到的 DOM 弹窗/遮罩/toast）。
  let clickProbeCount = 0
  let lastClickProbeAt = 0
  const shortUrl = (u: string) => (u.replace(/^https?:\/\//, '').split('?')[0].slice(0, 50) || 'about:blank')
  /** 主 frame DOM 摘要：元素总数 + 可见 fixed/sticky 大层（弹窗/遮罩/toast 多为 fixed） */
  const domSummary = async (): Promise<{ total: number; fixed: string[] } | null> => {
    try {
      const res = await session.page.evaluate(() => {
        const all = document.querySelectorAll('body *')
        const fixed: string[] = []
        for (const el of Array.from(all)) {
          const cs = getComputedStyle(el)
          if (cs.position !== 'fixed' && cs.position !== 'sticky') continue
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
          const r = el.getBoundingClientRect()
          if (r.width * r.height < innerWidth * innerHeight * 0.08) continue
          const cls = typeof el.className === 'string' && el.className.trim()
            ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''
          const one = `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}(${Math.round(r.width)}x${Math.round(r.height)})`
          if (!fixed.includes(one)) fixed.push(one)
          if (fixed.length >= 4) break
        }
        return { total: all.length, fixed }
      })
      return (res as { total: number; fixed: string[] }) || null
    } catch { return null }
  }
  async function probeClick(x: number, y: number, kind: string) {
    if (clickProbeCount >= 24 || Date.now() - lastClickProbeAt < 600) return
    lastClickProbeAt = Date.now()
    clickProbeCount++
    const parts: string[] = []
    for (const frame of session.page.frames()) {
      try {
        // elementsFromPoint 用的是 frame 自身布局视口坐标；而 x/y 是主视口坐标。
        // iframe 可能被 CSS transform: scale() 缩放（如 Cocos WebView 的 #webview-wrapper），
        // boundingBox 给的是主视口里的显示尺寸，因此要按 frame.innerWidth/bb.width 还原缩放，
        // 否则探测坐标会偏 ~1.7 倍，日志把实际命中的 svg/遮罩误报成按钮。
        let lx = x
        let ly = y
        let scaleNote = ''
        if (frame !== session.page.mainFrame()) {
          try {
            const fe = await frame.frameElement()
            const bb = await fe.boundingBox()
            await fe.dispose?.().catch(() => {})
            if (bb && bb.width > 0 && bb.height > 0) {
              const dim = await frame.evaluate(() => ({
                w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio,
              })) as { w: number; h: number; dpr: number } | null
              const sx = (dim?.w || bb.width) / bb.width
              const sy = (dim?.h || bb.height) / bb.height
              lx = (x - bb.x) * sx
              ly = (y - bb.y) * sy
              scaleNote = ` [${dim?.w ?? '?'}×${dim?.h ?? '?'}@${dim?.dpr ?? '?'} 缩放${sx.toFixed(2)} 探测(${Math.round(lx)},${Math.round(ly)})]`
            }
          } catch { /* 已卸载/取不到偏移：仍按主视口坐标探测 */ }
        }
        const r = await frame.evaluate(([px, py]: [number, number]) => {
          const ip = (window as any).__gtInputProbe?.()
          const evtNote = ip
            ? ` 事件[ts=${ip.touchstart} tm=${ip.touchmove} te=${ip.touchend} ${ip.touchcancel ? `tc=${ip.touchcancel} ` : ''}pd=${ip.pointerdown} pu=${ip.pointerup} md=${ip.mousedown} mu=${ip.mouseup} click=${ip.click}${ip.last ? ` last=${ip.last}` : ''}]`
            : ''
          const list = document.elementsFromPoint(px, py) || []
          if (!list.length) return ip ? { chain: '', covers: 0, hit: '', evtNote } : null
          const desc = (e: Element) => {
            const tag = e.tagName.toLowerCase()
            const id = e.id ? '#' + e.id : ''
            const cls = typeof (e as any).className === 'string' && (e as any).className.trim()
              ? '.' + (e as any).className.trim().split(/\s+/).slice(0, 2).join('.') : ''
            return tag + id + cls
          }
          const top = list[0] as HTMLElement
          const rect = top.getBoundingClientRect?.()
          const covers = rect ? Math.round((rect.width * rect.height) / Math.max(1, window.innerWidth * window.innerHeight) * 100) : 0
          const clickable = top.closest?.('button,a,[role=button],input,select,textarea,label') as HTMLElement | null
          const hit = clickable ? desc(clickable) : ''
          return { chain: list.slice(0, 3).map(desc).join(' > '), covers, hit, evtNote }
        }, [lx, ly] as [number, number]) as { chain: string; covers: number; hit: string; evtNote: string } | null
        if (r) parts.push(`${shortUrl(frame.url())}${scaleNote} [${r.chain} 覆盖${r.covers}%${r.hit ? ` 命中=${r.hit}` : ''}${r.evtNote}]`)
      } catch { /* 跨域/已卸载 frame 跳过 */ }
    }
    if (!parts.length) return
    const before = await domSummary()
    emitEvent(run, dr, deviceIdx, {
      ts: Date.now(), level: 'info', type: 'click_probe',
      text: `点击落点探测 (${Math.round(x)},${Math.round(y)} ${kind})：${parts.join(' | ')}${before ? ` ｜ DOM 元素=${before.total} fixed=${before.fixed.length}` : ''}`,
    })
    // 350ms 后对比 DOM：点击是否引发了 canvas 帧源看不到的 DOM 变化（弹窗/遮罩/toast）
    setTimeout(() => {
      void domSummary().then((after) => {
        if (!after) return
        const added = before ? after.total - before.total : 0
        const fixedAdded = after.fixed.filter(f => !(before?.fixed || []).includes(f))
        emitEvent(run, dr, deviceIdx, {
          ts: Date.now(), level: 'info', type: 'click_probe',
          text: `点击后 DOM（${Math.round(x)},${Math.round(y)}）：元素 ${before ? before.total : '?'}→${after.total}${added ? ` (${added > 0 ? '+' : ''}${added})` : ''} ｜ fixed 层 ${fixedAdded.length ? fixedAdded.join(', ') : '无变化'}`,
        })
      })
    }, 350)
  }

  /**
   * 触摸事件单独走一条串行链：touchStart/move/end 必须按到达顺序被渲染进程消费。
   * 高频 move 在 12ms 窗口内只保留最新坐标；发送期间又到达的更新直接覆盖未发送的点，
   * 避免 CDP 变慢时积压一串过期坐标（表现为滑动发飘、松手延迟）。
   */
  const TOUCH_MOVE_COALESCE_MS = 12
  let touchChain: Promise<void> = Promise.resolve()
  /** 每指只留最新坐标：多指时不能互相覆盖 */
  const pendingMoves = new Map<number, { x: number; y: number }>()
  let moveTimer: ReturnType<typeof setTimeout> | null = null
  /** move 任务是否已在串行链中；为 true 时新 move 只更新 pendingMoves，不再入链 */
  let moveSending = false

  function flushPendingMoves() {
    moveTimer = null
    if (moveSending || !pendingMoves.size) return
    // 只在链路空闲时取一次快照：发送期间到达的更新留给下一轮，
    // CDP 慢时自动折叠成最新坐标，既不会积压过期点，也不会把后续 move 全部饿死。
    const moves = [...pendingMoves.entries()]
    pendingMoves.clear()
    moveSending = true
    touchChain = touchChain.then(async () => {
      for (const [pointerId, p] of moves) await dragMove(pointerId, p.x, p.y)
    }).catch(() => {}).finally(() => {
      moveSending = false
      if (pendingMoves.size && !moveTimer) moveTimer = setTimeout(flushPendingMoves, TOUCH_MOVE_COALESCE_MS)
    })
  }

  function queueTouchMove(pointerId: number, x: number, y: number) {
    pendingMoves.set(pointerId, { x, y })
    if (!moveTimer) moveTimer = setTimeout(flushPendingMoves, TOUCH_MOVE_COALESCE_MS)
  }

  /** 非 move 的触摸动作：先把已缓存的各指 move 发出去，再执行本动作，保证终点准确 */
  function queueTouchTask(task: () => Promise<void> | void) {
    if (moveTimer) { clearTimeout(moveTimer); moveTimer = null }
    const moves = [...pendingMoves.entries()]
    pendingMoves.clear()
    touchChain = touchChain.then(async () => {
      for (const [pointerId, p] of moves) await dragMove(pointerId, p.x, p.y)
      await task()
    }).catch((e) => { reportInputError('touchChain', e) })
  }

  /**
   * 统一输入调度器：所有接管动作（拖拽/键盘/点击/滑动）走同一入口。
   * - 高频 dragMove 可合并：同一指针只保留最新坐标，避免 30fps 输入在网络/CDP 慢时堆积。
   * - 其余动作按到达顺序执行；CDP 同 session 保证命令有序，不逐条 await 往返。
   * - 统一打标（静默期/补帧）与超时诊断，消除三条路径行为不一致导致的卡顿。
   */
  interface InputJob {
    run: () => Promise<void> | void
    /** 相同 key 的待执行任务互相覆盖（只保留最新）——用于 dragMove */
    coalesceKey?: string
    /** 需要保序的动作（键盘 down/up/sync）：在同一条链上串行，避免修饰键状态竞态 */
    serial?: boolean
  }
  const inputJobs: InputJob[] = []
  let inputFlushScheduled = false
  let inputJobsDropped = 0
  let serialChain: Promise<void> = Promise.resolve()
  const INPUT_JOB_LIMIT = 64

  function flushInputJobs() {
    inputFlushScheduled = false
    const jobs = inputJobs.splice(0)
    if (inputJobsDropped >= 20) {
      if (dr) {
        emitEvent(run, dr, deviceIdx, {
          ts: Date.now(), level: 'info', type: 'input_stats',
          text: `输入调度：已合并/丢弃 ${inputJobsDropped} 条高频指令（拖拽/重复按键）`,
        })
      }
      inputJobsDropped = 0
    }
    for (const job of jobs) {
      if (job.serial) {
        // 按键保序：修饰键对齐必须按到达顺序，不能并发
        serialChain = serialChain.then(async () => {
          await Promise.race([
            Promise.resolve(job.run()),
            new Promise<void>(resolve => setTimeout(resolve, 3000)),
          ])
        }).catch(() => { /* 单条失败不中断后续按键 */ })
      } else {
        // 触控/点击：直接下发，CDP 同 session 保序，不等待往返
        void Promise.resolve(job.run()).catch((e) => { reportInputError('dispatch', e) })
      }
    }
  }

  function submitInput(job: InputJob) {
    let merged = false
    if (job.coalesceKey) {
      // 向前找同 key 的待执行任务并覆盖；遇到非合并任务（start/end）则停止
      for (let i = inputJobs.length - 1; i >= 0; i--) {
        const prev = inputJobs[i]!
        if (!prev.coalesceKey) break
        if (prev.coalesceKey === job.coalesceKey) {
          inputJobs[i] = job
          inputJobsDropped++
          merged = true
          break
        }
      }
    }
    if (!merged) inputJobs.push(job)
    // 队列上限保护：极端情况下丢弃最早的合并任务，防止无界堆积
    if (inputJobs.length > INPUT_JOB_LIMIT) {
      inputJobs.splice(0, inputJobs.length - INPUT_JOB_LIMIT)
      inputJobsDropped++
    }
    if (!inputFlushScheduled) {
      inputFlushScheduled = true
      queueMicrotask(flushInputJobs)
    }
  }

  /**
   * 输入统一入口：打保护标记、按需补帧，然后交给调度器。
   * touchStart/End 用长静默期保护短手势；持续 move 不停抓帧，改用节流补帧保持跟手。
   */
  function dispatchInput(action: string, job: InputJob) {
    const inGesture = action === 'dragStart' || action === 'dragMove' || action === 'dragEnd' || action === 'swipe'
    // 持续 move 只标记 drag；start/end/swipe 标记 touch（时长由 INPUT_QUIET_MS 决定，默认 0）
    const kind: InputKind = action === 'dragMove' ? 'drag' : inGesture ? 'touch' : 'key'
    markInput(run.id, deviceIdx, kind)
    if (!inGesture) kickFrameAfterKey()
    // 手势从按下那一刻就拉满帧率（原仅 dragMove 拉、且上限固定 20fps，滑动开头的 150ms 和拖尾都会被削掉）
    else gestureFrameKickers.get(inputKey(run.id, deviceIdx))?.()
    // 点击/按键/抬手可能改变主页面 DOM（弹窗、余额、页签）：稍后补刷一次整屏底图（多次输入自动合并）；
    // 拖动中的高频 move 不逐次触发，等抬手后统一补刷
    if (action !== 'dragMove') baseRefreshKickers.get(inputKey(run.id, deviceIdx))?.(250)
    submitInput(job)
  }

  /** 起点：触屏登记触点并发 touchStart；非触屏移动鼠标并按下 */
  async function dragStart(pointerId: number, x: number, y: number) {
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
  async function dragEnd(pointerId: number, x?: number, y?: number) {
    if (deviceHasTouch) {
      const pos = activeTouches.get(pointerId)
      if (!activeTouches.delete(pointerId)) return
      await session.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: touchPoints() })
      const px = pos?.x ?? x
      const py = pos?.y ?? y
      if (px !== undefined && py !== undefined) void probeClick(px, py, 'touchEnd')
    } else {
      if (!mouseDragging) return
      mouseDragging = false
      await session.page.mouse.up()
      if (x !== undefined && y !== undefined) void probeClick(x, y, 'mouseUp')
    }
  }

  /** 会话结束/WS 断开时释放所有残留按压，避免页面一直处于按下状态 */
  function releaseDrag() {
    if (deviceHasTouch) {
      for (const id of Array.from(activeTouches.keys())) {
        submitInput({ run: () => queueTouchTask(() => dragEnd(id)) })
      }
    } else if (mouseDragging) {
      submitInput({ run: () => dragEnd(0) })
    }
  }

  // ---- 键盘直控：真实 keydown/keyup + 修饰键状态同步 ----
  type Modifiers = { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }
  const NO_MODIFIERS: Modifiers = { ctrl: false, shift: false, alt: false, meta: false }
  /** 服务端持有的修饰键状态，按每个事件的 modifiers 对齐，避免组合键卡住 */
  let heldModifiers: Modifiers = { ...NO_MODIFIERS }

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
    dispatchInput('keyDown', {
      serial: true,
      run: async () => {
        await syncModifiers(mods, session.page.keyboard)
        if (isModifier(key)) return
        await session.page.keyboard.down(key)
      },
    })
  }

  function keyboardUp(key: string, mods: Modifiers) {
    dispatchInput('keyUp', {
      serial: true,
      run: async () => {
        if (!isModifier(key)) await session.page.keyboard.up(key)
        await syncModifiers(mods, session.page.keyboard)
      },
    })
  }

  /** 会话结束/失焦时释放所有修饰键与按住的键，避免设备里「按键卡住」 */
  function releaseKeyboard() {
    submitInput({ serial: true, run: () => syncModifiers(NO_MODIFIERS, session.page.keyboard) })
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
    if (dr) {
      dr.landscape = landscape
      saveRun(run)
      emitTopic<'rotation'>(rotationTopic(run.id, deviceIdx), { runId: run.id, deviceIdx, landscape })
    }
    // iframe 内的游戏也要收到 resize/orientationchange；单个 frame 失效不影响整次旋转。
    await Promise.allSettled(session.page.frames().map(frame => frame.evaluate(() => {
      window.dispatchEvent(new Event('resize'))
      window.dispatchEvent(new Event('orientationchange'))
      ;(window.screen.orientation as any)?.dispatchEvent?.(new Event('change'))
    })))
    try {
      const shot = await session.captureCdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: false,
      }) as { data?: string }
      // dedupe=true 保持 lastHashes 与最后广播帧同步（PNG 与 JPEG hash 必不同，旋转帧仍会广播）
      if (shot.data) broadcastFrame(run.id, deviceIdx, Buffer.from(shot.data, 'base64'), true)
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
    // 导航后旧 frame 失效，清空聚焦缓存，下一次输入重新定位输入框
    clearFocusedFrame(inputKey(run.id, deviceIdx))
    if (dr?.landscape) void enqueueRotation(true)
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
   * 用户点「截图」时直接从 CDP 抓一帧 PNG 无损图并落盘。
   * 不再走前端 canvas.toBlob：那张 canvas 画的本来就是 q80 的帧流图，
   * 再编码一次只会二次损失，且抓到的是显示帧而非浏览器当前真实画面。
   */
  async function captureStill(requestId?: string) {
    try {
      const shot = await session.captureCdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: false,
      }) as { data?: string }
      if (!shot.data) throw new Error('CDP 未返回截图数据')
      const buf = Buffer.from(shot.data, 'base64')
      const key = artifactKey(run.id, deviceIdx, `capture-${Date.now()}.png`)
      await putObject(key, buf, 'image/png')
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

  /** 键盘输入后尽快补一帧：把帧率拉回并缩短调度，让打字结果及时出现在画面上 */
  const kickerKey = inputKey(run.id, deviceIdx)
  function kickFrameAfterKey() {
    inputFrameKickers.get(kickerKey)?.()
  }

  const handler = (msg: WsClientMessage) => {
    if (msg.type !== 'takeover') return
    if (msg.action === 'capture') { void captureStill(msg.requestId); return }
    if (msg.action === 'copy') { void copySelection(msg.requestId); return }
    if (msg.action === 'rotate') { void enqueueRotation(!!msg.landscape, msg.requestId); return }
    if (msg.action === 'network' && msg.mode) { void enqueueNetworkMode(msg.mode, msg.requestId); return }

    // 所有交互输入统一经 dispatchInput：打标 + 补帧 + 合并 + 超时
    if (msg.action === 'dragStart' && msg.pointerId !== undefined && msg.x !== undefined && msg.y !== undefined) {
      dispatchInput(msg.action, { run: () => queueTouchTask(() => dragStart(msg.pointerId!, msg.x!, msg.y!)) })
    } else if (msg.action === 'dragMove' && msg.pointerId !== undefined && msg.x !== undefined && msg.y !== undefined) {
      // 高频移动在服务端 8ms 窗口内合并，只把最新坐标写进触摸串行链
      dispatchInput(msg.action, {
        coalesceKey: `move:${msg.pointerId}`,
        run: () => { queueTouchMove(msg.pointerId!, msg.x!, msg.y!) },
      })
    } else if (msg.action === 'dragEnd' && msg.pointerId !== undefined) {
      dispatchInput(msg.action, {
        run: () => queueTouchTask(async () => {
          await dragEnd(msg.pointerId!, msg.x, msg.y)
          markInput(run.id, deviceIdx, 'key')
          kickFrameAfterKey()
        }),
      })
    } else if (msg.action === 'keyDown' && msg.key) {
      keyboardDown(msg.key, msg.modifiers ?? NO_MODIFIERS)
    } else if (msg.action === 'keyUp' && msg.key) {
      keyboardUp(msg.key, msg.modifiers ?? NO_MODIFIERS)
    } else if (msg.action === 'keySync' && msg.modifiers) {
      dispatchInput(msg.action, { serial: true, run: () => syncModifiers(msg.modifiers!, session.page.keyboard) })
    } else if (msg.action === 'insertText' && msg.text) {
      // 粘贴/IME 组字：先聚焦设备内输入框再整体插入，否则焦点在 body 时文本丢失。
      dispatchInput(msg.action, {
        run: async () => {
          await focusEditable(session.page, kickerKey)
          await session.page.keyboard.insertText(msg.text!)
          markInput(run.id, deviceIdx, 'key')
          kickFrameAfterKey()
        },
      })
    } else if (msg.action === 'tap' && msg.x !== undefined && msg.y !== undefined) {
      dispatchInput(msg.action, {
        run: async () => {
          await tapAt(session.page, deviceHasTouch, msg.x!, msg.y!)
          void probeClick(msg.x!, msg.y!, 'tap')
          // 点击真正落到页面后再补一帧：点击触发的第一帧视觉反馈（弹窗/切开/特效）不被漏掉
          markInput(run.id, deviceIdx, 'key')
          kickFrameAfterKey()
        },
      })
    } else if (msg.action === 'swipe'
      && msg.fromX !== undefined && msg.fromY !== undefined
      && msg.toX !== undefined && msg.toY !== undefined) {
      dispatchInput(msg.action, {
        run: async () => {
          await swipeAt(session, deviceHasTouch, msg.fromX!, msg.fromY!, msg.toX!, msg.toY!)
          markInput(run.id, deviceIdx, 'key')
          kickFrameAfterKey()
        },
      })
    } else if (msg.action === 'key' && msg.key) {
      const key = msg.key
      dispatchInput(msg.action, {
        coalesceKey: `key:${key}`,
        serial: true,
        run: async () => {
          // 先聚焦输入框，否则页面跳转后焦点在 body，type/press 打不到新页面输入框
          await focusEditable(session.page, kickerKey)
          // press() 只接受单个键名，传字符串（如注册账号 "hello"）会抛错被吞，
          // 表现为游戏输入框里打字没反应。控制键用 press，普通文本用 type 逐字符输入。
          const isControlKey = /^(Enter|Tab|Backspace|Delete|Escape|Esc|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Space|F\d{1,2}|Control|Shift|Alt|Meta)$/i.test(key)
          if (isControlKey) await session.page.keyboard.press(key)
          else await session.page.keyboard.type(key)
          markInput(run.id, deviceIdx, 'key')
          kickFrameAfterKey()
        },
      })
    }
  }
  onTopic<'takeover'>(topic, handler)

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
  onTopic<'command'>(cmdTopic, cmdHandler)

  return () => {
    offTopic<'takeover'>(topic, handler)
    offTopic<'command'>(cmdTopic, cmdHandler)
    session.page.off('framenavigated', onNavigate)
    stopWeakGlitch()
    if (moveTimer) { clearTimeout(moveTimer); moveTimer = null }
    pendingMoves.clear()
    releaseDrag()
    releaseKeyboard()
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/**
 * 初始导航重试：远端偶发「请求一直挂着、超时内不 commit」（无 DNS/TLS 失败码），
 * 单次 goto 会直接把窗口判失败并留下 about:blank 白帧。拆成多次短超时并重置页面再试。
 */
async function gotoWithRetry(
  page: Page,
  url: string,
  onRetry: (attempt: number, err: unknown, ms: number) => void,
  attempts = 3,
  timeoutMs = 20_000,
): Promise<void> {
  let lastErr: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now()
    try {
      await page.goto(url, { waitUntil: 'commit', timeout: timeoutMs })
      return
    } catch (err) {
      lastErr = err
      if (attempt === attempts) break
      onRetry(attempt, err, Date.now() - started)
      // 取消挂起的导航，避免下一次 goto 与旧请求竞争
      await page.goto('about:blank', { waitUntil: 'commit', timeout: 5000 }).catch(() => {})
      await sleep(300)
    }
  }
  throw lastErr
}

/**
 * 被动采样网络延迟：取最近 12s 内 Resource Timing 的中位数（真实请求 requestStart→responseEnd），
 * 没有可用样本时退回 navigator.connection.rtt。不主动发探测请求，不干扰游戏网络。
 */
async function sampleNetLatency(page: Page): Promise<{ ms: number | null; source: 'resource' | 'rtt' | 'none' }> {
  try {
    const got = await page.evaluate(() => {
      const now = performance.now()
      const values = performance.getEntriesByType('resource')
        .filter((e: any) => e.responseEnd > e.requestStart && now - e.responseEnd < 12_000)
        .map((e: any) => e.responseEnd - e.requestStart)
        .filter((v: number) => v > 0 && v < 10_000)
        .sort((a: number, b: number) => a - b)
      const median = values.length ? Math.round(values[Math.floor(values.length / 2)]!) : null
      const conn: any = (navigator as any).connection
      const rtt = conn && typeof conn.rtt === 'number' && conn.rtt > 0 ? Math.round(conn.rtt) : null
      return { median, rtt }
    })
    if (got.median !== null) return { ms: got.median, source: 'resource' }
    if (got.rtt !== null) return { ms: got.rtt, source: 'rtt' }
  } catch { /* 导航瞬间 evaluate 可能失败，下一轮重试 */ }
  return { ms: null, source: 'none' }
}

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
    // 不逐条 await：CDP 同 session 保证顺序，等每次往返会让 12 步滚屏累计几百 ms 延迟
    for (let i = 1; i <= STEPS; i++) {
      const t = i / STEPS
      void session.cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: tp(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t),
      }).catch(() => {})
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
/** 单次 evaluate 超时：卡住的 frame 不能拖住整条按键队列 */
const FRAME_EVAL_TIMEOUT_MS = 800
function frameEval<T>(frame: ReturnType<Page['frames']>[number], fn: () => T): Promise<T | null> {
  return Promise.race([
    frame.evaluate(fn).catch(() => null),
    new Promise<null>(resolve => setTimeout(() => resolve(null), FRAME_EVAL_TIMEOUT_MS)),
  ])
}

/** 上次聚焦成功的 frame：连续 IME 组字时复用，避免每次都遍历全部 iframe */
const focusedFrames = new Map<string, ReturnType<Page['frames']>[number]>()
const clearFocusedFrame = (key: string) => focusedFrames.delete(key)

async function focusEditable(page: Page, cacheKey = ''): Promise<boolean> {
  const frames = page.frames()

  // 1) 先查上次聚焦的 frame，绝大多数连续输入都命中，直接省掉整轮遍历
  const cached = cacheKey ? focusedFrames.get(cacheKey) : undefined
  if (cached && frames.includes(cached)) {
    const ok = await frameEval(cached, () => {
      const el = document.activeElement as HTMLElement | null
      if (!el) return false
      const tag = el.tagName.toLowerCase()
      return tag === 'input' || tag === 'textarea' || el.isContentEditable
    })
    if (ok) return true
  }

  // 2) 焦点不在缓存 frame：并行查所有 frame，等最先命中的那个（不再串行逐个等超时）
  const activeChecks = await Promise.all(frames.map(frame => frameEval(frame, () => {
    const el = document.activeElement as HTMLElement | null
    if (!el) return false
    const tag = el.tagName.toLowerCase()
    return tag === 'input' || tag === 'textarea' || el.isContentEditable
  }).then(v => v ? frame : null)))
  const activeFrame = activeChecks.find(Boolean)
  if (activeFrame) {
    if (cacheKey) focusedFrames.set(cacheKey, activeFrame)
    return true
  }

  // 3) 焦点丢了：从后往前找可见输入框（游戏页常嵌在 iframe 里，主 frame 多是空壳）。
  //    并行发起，按原顺序取第一个命中，避免慢 frame 串行累加。
  const finds = await Promise.all([...frames].reverse().map(frame => frameEval(frame, () => {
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
  }).then(v => v ? frame : null)))
  const target = finds.find(Boolean)
  if (target) {
    if (cacheKey) focusedFrames.set(cacheKey, target)
    return true
  }
  return false
}

/** runStep 上下文：游戏就绪配置 + 用例顶层超时 + 本实例批量变量 */
interface StepContext {
  game: { engine: string; readyCondition?: string }
  variables: RunVariables
  defaultTimeout: number
}

/**
 * 把 ${name} 占位符替换为当前实例的批量变量。
 * 整串占位符保留原类型（数字/布尔），嵌入字符串时转文本；缺失变量保留原样便于排查。
 */
function resolveVariables(value: any, vars: RunVariables): any {
  if (typeof value === 'string') {
    const whole = value.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/)
    if (whole) {
      const k = whole[1]!
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : value
    }
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k) => {
      const v = Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : undefined
      return v === undefined || v === null ? '' : String(v)
    })
  }
  if (Array.isArray(value)) return value.map(v => resolveVariables(v, vars))
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {}
    for (const [k, v] of Object.entries(value)) out[k] = resolveVariables(v, vars)
    return out
  }
  return value
}

/** 给 Promise 加超时：到点报错但不清底层任务，避免 CDP 调用悬挂时整条用例卡死 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms)
    promise.then(
      v => { clearTimeout(timer); resolve(v) },
      e => { clearTimeout(timer); reject(e) },
    )
  })
}

/**
 * 在页面上下文执行一个业务动作。
 * frame 未指定时：主 frame 优先，脚本返回 undefined 表示「不处理本 frame」，继续遍历。
 */
async function runBusinessAction(page: Page, action: BusinessAction, args: Record<string, any>) {
  const frames = page.frames()
  const candidates = action.frame
    ? frames.filter(f => f.url().includes(action.frame!))
    : [page.mainFrame(), ...frames.filter(f => f !== page.mainFrame())]
  if (!candidates.length) throw new Error(`action ${action.id}: 未找到匹配 frame（${action.frame}）`)

  for (const frame of candidates) {
    try {
      const raw = await withTimeout(
        frame.evaluate(async ({ body, a }) => {
          // script 是函数体，args 为形参；允许 await，返回值需可 JSON 序列化
          const fn = new Function('args', `return (async () => { ${body} })()`)
          const out = await (fn as (x: any) => Promise<any>)(a)
          if (out === undefined) return null
          return JSON.parse(JSON.stringify(out))
        }, { body: action.script, a: args }),
        action.timeoutMs || 30_000,
        `action ${action.id}`,
      )
      if (raw === null) continue // 约定：undefined = 本 frame 不处理（还没开始操作，可安全换 frame）
      return raw as { ok?: boolean; data?: unknown; error?: string }
    } catch (err: any) {
      const msg = err?.message || String(err)
      // 提交类动作（如点 Log In）成功后页面会跳转，导致 evaluate 上下文被销毁。
      // 这类 action 显式声明 successOnNavigation 后，把导航视为成功信号：等页面稳定即返回。
      if (action.successOnNavigation && /execution context was destroyed|navigat|detached/i.test(msg)) {
        try { await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }) } catch { /* 导航可能已完成 */ }
        return { ok: true, data: { navigated: true } }
      }
      // 脚本抛错说明已在该 frame 开始操作（如点了 Login/Register），换 frame 重跑会重复副作用、污染页面状态。
      // 直接把首个错误抛给调用方，便于按真实现场排查。
      throw new Error(`action ${action.id} 执行失败：${msg}`)
    }
  }
  throw new Error(`action ${action.id} 执行失败：所有 frame 均未处理`)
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
      while (Date.now() - start < timeout) {
        if (await probeReady(page, mode, expression)) {
          emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'ready', text: `页面就绪（mode=${mode}）` })
          return
        }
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
      const shot = await session.captureCdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: false,
      }) as { data?: string }
      if (!shot.data) throw new Error('CDP 未返回截图数据')
      const buf = Buffer.from(shot.data, 'base64')
      const keyName = artifactKey(run.id, deviceIdx, `${name}-${Date.now()}.png`)
      // 截图走服务端直接上传（Buffer 小，省一次签发往返）
      await putObject(keyName, buf, 'image/png')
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
    case 'action': {
      // 游戏业务动作：平台只按 id 取外置 YAML 并在页面上下文执行，参数经 ${name} 替换。
      const id = typeof arg === 'string' ? arg : arg?.id
      if (!id) throw new Error('action 缺少 id')
      const action = findBusinessAction(id)
      if (!action) throw new Error(`业务动作不存在：${id}（检查 config/business-actions/ 或 data/business-actions/）`)

      const rawArgs = typeof arg === 'string' ? {} : (arg.args || {})
      const args = resolveVariables(rawArgs, ctx.variables) as Record<string, any>
      for (const p of action.params || []) {
        if (args[p.name] === undefined || args[p.name] === null || args[p.name] === '') {
          if (p.default !== undefined) args[p.name] = p.default
          else if (p.required) throw new Error(`action ${id} 缺少必填参数 ${p.name}`)
        }
      }

      const started = Date.now()
      let result: { ok?: boolean; data?: unknown; error?: string } | undefined
      let attempt = 0
      let lastErr = ''
      for (; attempt <= (action.retries || 0); attempt++) {
        try {
          result = await runBusinessAction(page, action, args)
          if (result?.ok === false) throw new Error(result.error || '业务动作返回失败')
          lastErr = ''
          break
        } catch (err: any) {
          lastErr = err?.message || String(err)
          if (attempt < (action.retries || 0)) {
            emitEvent(run, dr, deviceIdx, {
              ts: Date.now(), level: 'warn', type: 'action',
              text: `action ${id} 第 ${attempt + 1} 次失败，重试：${lastErr}`,
            })
            await sleep(300)
          }
        }
      }
      const ok = !lastErr
      const ms = Date.now() - started
      const entry = {
        id,
        ok,
        data: ok ? (result?.data ?? null) : undefined,
        error: lastErr || undefined,
        ms,
        attempt,
      }
      dr.actionResults = dr.actionResults || []
      dr.actionResults.push(entry)
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: ok ? 'info' : 'error', type: 'action',
        text: `action ${id} ${ok ? 'OK' : '失败'}（${ms}ms，第 ${attempt} 次）${entry.data !== undefined ? ` data=${JSON.stringify(entry.data).slice(0, 300)}` : ''}${entry.error ? ` error=${entry.error}` : ''}`,
      })
      if (!ok) throw new Error(`action ${id} 失败：${lastErr}`)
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
      // 通用 JS 断言：遍历所有 frame 执行表达式，任一为真即通过（与 waitReady expression 同规则）
      if (arg.expression) {
        let ok = false
        for (const frame of page.frames()) {
          ok = await frame.evaluate((expr) => {
            try { return !!Function(`return (${expr})`)() } catch { return false }
          }, arg.expression).catch(() => false)
          if (ok) break
        }
        if (!ok) throw new Error(`assert 表达式不成立：${arg.expression}`)
      }
      if (arg.nodeVisible) {
        const found = await findNodeAnyFrame(page, arg.nodeVisible)
        if (!found || !found.node.active) throw new Error(`assert 节点不可见：${arg.nodeVisible}`)
      }
      if (arg.noPageError) {
        const errs = dr.events.filter(e => e.type === 'pageerror')
        if (errs.length) throw new Error(`assert 存在 pageerror：${errs[0]?.text || ''}`)
      }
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

/** 执行单设备运行（由内存队列调度，每个占 1 个槽） */
export async function executeDeviceRun(
  runId: string,
  deviceIdx: number,
  device: DeviceProfile,
): Promise<void> {
  const run = getRunInternal(runId)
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
  emitTopic<'status'>(statusTopic(runId), { runId, deviceIdx, status: 'running' })
  saveRun(run)

  const scope = new RunScope({ runId, deviceIdx, dr })
  scope.onDispose(() => {
    inputActivity.delete(inputKey(runId, deviceIdx))
    inputFrameKickers.delete(inputKey(runId, deviceIdx))
    gestureFrameKickers.delete(inputKey(runId, deviceIdx))
    baseRefreshKickers.delete(inputKey(runId, deviceIdx))
    clearFocusedFrame(inputKey(runId, deviceIdx))
  })
  let session: Session | null = null
  let recorder: FrameRecorder | null = null
  let frameTimer: ReturnType<typeof setInterval> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  /** 实时帧降采样 clip；无观看者/横屏时不用，静态截图始终全 DPR */
  let frameClip: { x: number; y: number; width: number; height: number; scale: number } | undefined

  try {
    const game = getGamesForUser(run.ownerId).find(g => g.id === run.gameId)
    const testCase = getCasesForUser(run.ownerId).find(c => c.id === run.caseId)
    if (!game || !testCase) throw new Error('游戏或用例不存在')

    session = scope.useSession(await openSession(device, deviceIdx, runId))
    recorder = new FrameRecorder(runId, deviceIdx, (e) => emitEvent(run, dr, deviceIdx, e), !!cfg.recordingEnabled, session.recordCdp, FRAME_FPS)
    scope.onDispose(attachTakeover(run, session, deviceIdx, device))

    // 唯一帧源：Page.captureScreenshot。screencast 只有 1x CSS 帧，拿不到真 3x 物理像素；
    // captureScreenshot 按 surface 的 DPR 出图。代价是每张都要全 surface copy + 编码，
    // 因此串行抓帧 + 按画面变化自适应帧率 + 交互窗口让路给输入。
    // 无人观看时尽快停抓帧：3x JPEG 编码非常吃 CPU，15s 宽限会白白拖低游戏帧率
    const IDLE_GRACE_MS = 3_000
    const recording = !!cfg.recordingEnabled
    let frameMode: 'active' | 'sparse' | 'paused' = 'active'
    /** 在闭包里读取当前帧模式：直接比较会被进入函数时的窄化结果误判为恒 false */
    const isFramePaused = () => frameMode === 'paused'
    let viewers = viewerCount(runId, deviceIdx)
    // 抓帧流水线：单帧截图含 GPU 读回/编码约 80ms，主要在等合成器/编码延迟而非带宽，
    // 多路在途让各帧重叠执行（双并发与单发同耗时），后发先至时只保留最新序号帧。
    // 截图仍在独立 CDP 会话，不占输入队列；上限 4，过高会与游戏抢 GPU。
    const FRAME_INFLIGHT = Math.min(4, Math.max(1, Number(cfg.frameInflight) || 2))
    let inflightFrames = 0
    let frameSeq = 0
    let lastAppliedSeq = 0
    let lastDispatchAt = 0
    /** 已排定的下一帧预计触发时刻（ms）：手势/输入补帧据此判断要不要把静止档排下的低频定时器提前 */
    let frameDueAt = 0
    let sessionDead = false
    // 自适应状态：画面连续变化升频、连续静止降频；由在途上限自然限流，不再用单帧耗时封顶
    let currentFps = FRAME_FPS
    let lastFrameHash = 0
    let sameFrames = 0
    let captureMs = 0
    // 诊断计数：每 20 张报一次实际编码耗时与真实吞吐
    let statsFrames = 0
    let statsMs = 0
    let statsCdpMs = 0
    let statsWindowAt = 0

    const stopFrameTimer = () => {
      if (frameTimer) { clearTimeout(frameTimer); frameTimer = null }
      frameDueAt = 0
    }

    const markDead = (reason: string) => {
      if (sessionDead || dr.status !== 'running') return
      sessionDead = true
      stopFrameTimer()
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'error', type: 'run_error',
        text: `浏览器会话已关闭：${reason}`,
      })
      console.error(`[frame] 会话已关闭 run=${runId} idx=${deviceIdx}: ${reason}`)
    }
    scope.onDispose(session.onFatal(reason => markDead(reason)))
    session.context.on('close', () => markDead('页面上下文关闭'))
    session.page.on('close', () => markDead('页面关闭'))
    // 点击「Play」等按钮可能通过 window.open / target=_blank 打开新标签页：游戏在新标签里，
    // 当前页面自然完全不变（前景画面还是列表页，表现为「按钮点了没反应」）。这里显式记录。
    session.context.on('page', (p) => {
      if (p === session!.page) return
      if (sessionDead) return
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'warn', type: 'page_popup',
        text: `检测到新标签页：${p.url() || '(about:blank)'}（新窗口未接管帧/输入，若这是点击触发说明游戏开在了新标签页）`,
      })
    })

    /**
     * 递归 setTimeout 安排下一次抓帧发起：按当前自适应帧率控制节奏；
     * 在途已满时先不排，等某一路在 finally 里释放槽位后再继续。
     */
    const scheduleFrame = () => {
      if (frameTimer || sessionDead || frameMode === 'paused' || inflightFrames >= inflightLimit()) return
      const interval = 1000 / currentFps
      const wait = Math.max(0, interval - (Date.now() - lastDispatchAt))
      frameDueAt = Date.now() + wait
      frameTimer = scope.trackTimer(setTimeout(grabFrame, wait))
    }

    /**
     * 离散输入（点击/键盘/粘贴）后的补帧：帧率拉回上限、重置静止计数，静默期结束立刻抓一帧。
     * KEY_QUIET_MS 现为 0：定时器 0ms 触发，点击触发的弹窗/切开/伤害数字从第一帧就能看到。
     */
    inputFrameKickers.set(inputKey(runId, deviceIdx), () => {
      if (sessionDead || frameMode === 'paused') return
      // 输入后直接拉满当前帧源上限：原来只拉到 FRAME_FPS(10)，点击触发的短动画
      // 前半段仍按 10fps 抓，看起来就是点击卡顿
      currentFps = Math.max(currentFps, fpsCap())
      sameFrames = 0
      stopFrameTimer()
      frameTimer = scope.trackTimer(setTimeout(grabFrame, KEY_QUIET_MS))
    })

    /** 底图补刷：点击/拖动/键盘后主页面 DOM（弹窗/余额/页签）可能变化，稍后重截整屏底图 */
    baseRefreshKickers.set(inputKey(runId, deviceIdx), (delayMs = 250) => scheduleBaseSoon(delayMs))

    /**
     * 滑动补帧：帧率直接拉满当前帧源上限（原固定 20fps 会把拖尾轨迹削成 1/3 帧）。
     * 静止降频时可能已经排了一把 125ms 后的低频定时器——若比满速间隔更晚，先提前重排，
     * 否则手势开头这 100ms 仍然没有新帧（滑出轨迹的第一步看不到）。
     * 不能用无条件 stopFrameTimer：持续 move 每 8~16ms 调用一次，重排会让定时器永不触发。
     */
    gestureFrameKickers.set(inputKey(runId, deviceIdx), () => {
      if (sessionDead || frameMode === 'paused') return
      currentFps = Math.max(currentFps, fpsCap())
      sameFrames = 0
      const interval = 1000 / currentFps
      if (frameTimer && frameDueAt - Date.now() > interval + 4) stopFrameTimer()
      scheduleFrame()
    })

    // 页内 canvas 取帧状态。
    // - 页面加载/登录阶段没有 canvas 是常态，不能因此回退；不存在 canvas 的时间段继续走
    //   CDP 截图兜底（多路并发），同时低频探测页面，一旦 canvas 出现立即切回 canvas 取帧。
    // - 只有 canvas 已存在但取不到有效像素（跨域污染 / 空白）连续 3 次，才回退 CDP 截图；
    //   冷却 CANVAS_RETRY_MS 后自动重试恢复。
    // - 探测结果缓存到 canvasTarget（定位到的 frame），命中期间只 evaluate 该 frame。
    type CanvasGrab = {
      status: 'ok' | 'no-canvas' | 'frame-error' | 'blank' | 'dom-overlay' | 'error'
      data?: string
      w?: number
      h?: number
      count?: number
      sample?: string
      tags?: { img?: number; video?: number; svg?: number; div?: number; iframe?: number }
      reason?: string
      /** 帧内 DOM 覆盖层命中情况（仅 status=dom-overlay 时返回）：covered/total 为采样点被遮挡数 */
      overlay?: { covered: number; total: number }
      /** 取帧编码路径：worker=Blob Worker+OffscreenCanvas 后台编码；blob=toBlob 异步编码；dataurl=同步降级（会卡游戏线程） */
      via?: string
      /** 页内 Worker 状态：ok=生效；否则为不可用原因（CSP 拦截 / createImageBitmap 失败 / 超时等） */
      wdiag?: string
      /** canvas 在所在 frame 内的 CSS 矩形（仅 ok 时返回），用于换算主视口里的真实位置 */
      rect?: { x: number; y: number; w: number; h: number }
      /** 所在 frame 的视口尺寸（仅 ok 时返回） */
      vp?: { vw: number; vh: number }
      /** 取到本帧的 frame（内部字段，不落日志），供几何换算取 iframe 偏移 */
      frame?: any
    }
    let useScreenshotSource = FRAME_SOURCE === 'screenshot'
    let canvasFailStreak = 0
    let canvasRetryAt = 0
    let canvasSizeNote = ''
    let canvasSyncHits = 0
    let canvasVia = ''
    let canvasWorkerDiagLogged = ''
    let canvasTarget: any = null
    let lastCanvasProbeAt = 0
    let canvasDiagAt = 0
    const CANVAS_RETRY_MS = 60_000
    /** 未定位到 canvas 时的全量探测最小间隔：探测一次较贵（遍历全部 frame），不能用抓帧频率去扫 */
    const CANVAS_PROBE_MS = 2_000
    // ---- 底图（整屏截图）+ 主页面 DOM 覆盖层检测 ----
    // canvas 实时帧只含游戏 iframe 的主画布，顶部导航/弹窗/余额等主页面 DOM 不在其中。
    // 低频抓一张整屏 JPEG 当底图，前端先铺底图再贴 canvas 帧：游戏区维持 canvas 的 30fps 低延迟，
    // 主页面 DOM 也能显示。若主页面有 DOM 覆盖层（登录框/活动弹窗/loading 遮罩）压在 canvas 上，
    // canvas 帧会把它盖住，因此检测到覆盖层时临时切回整屏截图，覆盖层消失后先刷新底图再恢复 canvas 帧。
    type CanvasMainInfo = {
      rect: { x: number; y: number; w: number; h: number }
      frameBox?: { x: number; y: number; w: number; h: number }
      url: string
    }
    let lastCanvasInfo: CanvasMainInfo | null = null
    let overlayActive = false
    let overlayLastHit = false
    let overlayConsec = 0
    let overlayChecking = false
    let baseInflight = false
    let baseForcePending = false
    let baseLastAt = 0
    let baseLastHash = 0
    let baseKickTimer: ReturnType<typeof setTimeout> | null = null
    let needBaseBeforeCanvas = false
    // 在途底图抓取的完成信号：强制抓底图（首帧 canvas 广播前）时等待旧请求结束再抓新的一张，
    // 旧实现遇到 baseInflight 直接 return，首帧 canvas 会在没有/旧底图的情况下先发出，前端闪黑
    let baseInflightDone: Promise<void> = Promise.resolve()
    let baseLastDoneAt = 0
    // 帧内 canvas 暂不可用（页内 DOM 覆盖层 / canvas 空白）时按帧走整屏截图：
    // canvas 帧只含画布像素，盖上去会把 iframe 自带 loading 页、弹窗或黑画布直接显示出来
    let canvasHidden = false
    let canvasHiddenNote = ''
    // 连续 2 帧取到有效 canvas 画面才恢复，避免 loading 页淡出/弹窗动画时在截图与 canvas 间来回抖动
    let canvasVisibleStreak = 0

    const canBaseCapture = () =>
      !sessionDead && !useScreenshotSource && !overlayActive && !canvasHidden && !!canvasTarget && frameMode !== 'paused'

    /** 抓一张整屏 JPEG 作底图并广播；force=true 时忽略内容去重（切源/几何变化/覆盖层消失后必须重发） */
    const captureBaseNow = async (force = false): Promise<void> => {
      if (!canBaseCapture()) return
      const requestedAt = Date.now()
      while (baseInflight) {
        if (!force) return
        await baseInflightDone
        if (!canBaseCapture()) return
        // 等待期间若已有一张新底图广播（完成时间晚于本次请求发起时刻），强制请求即已满足
        if (baseLastDoneAt >= requestedAt) return
      }
      baseInflight = true
      baseLastAt = Date.now()
      let release!: () => void
      baseInflightDone = new Promise<void>((resolve) => { release = resolve })
      try {
        const shot = await session!.captureCdp.send('Page.captureScreenshot', {
          format: 'jpeg', quality: BASE_QUALITY,
          fromSurface: FRAME_FROM_SURFACE, captureBeyondViewport: false, optimizeForSpeed: true,
          ...(frameClip ? { clip: frameClip } : {}),
        }) as { data?: string }
        if (shot.data && !sessionDead && !overlayActive && !useScreenshotSource) {
          const h = frameHash(Buffer.from(shot.data, 'base64'))
          if (force || h !== baseLastHash) {
            baseLastHash = h
            broadcastFrameBase(run.id, deviceIdx, shot.data)
          }
        }
      } catch { /* 导航/切覆盖层瞬间可能失败，下一次定时再刷 */ }
      finally {
        baseInflight = false
        baseLastDoneAt = Date.now()
        release()
      }
    }

    /** 合并式底图补刷：连点/拖动期间只保留最后一次定时，避免每 16ms 截一张整屏 */
    const scheduleBaseSoon = (delayMs = 120, force = false) => {
      if (sessionDead) return
      if (force) baseForcePending = true
      if (baseKickTimer) clearTimeout(baseKickTimer)
      baseKickTimer = scope.trackTimer(setTimeout(() => {
        baseKickTimer = null
        if (!canBaseCapture()) return
        const f = baseForcePending
        baseForcePending = false
        void captureBaseNow(f)
      }, Math.max(0, delayMs)))
    }

    // canvas 取帧（toBlob 异步编码）时给游戏线程留余量：上限压到 CANVAS_MAX_FPS；
    // 截图兜底/覆盖层整屏帧/帧内 canvas 暂不可用（DOM 覆盖或空白）时用全局上限
    const fpsCap = () => (useScreenshotSource || overlayActive || canvasHidden ? MAX_FRAME_FPS : Math.min(MAX_FRAME_FPS, CANVAS_MAX_FPS))
    // canvas 取帧编码已异步（toBlob/Worker），允许少量并发把吞吐拉到 40fps+；
    // 走截图兜底/覆盖层整屏截图/帧内 canvas 暂不可用时用 FRAME_INFLIGHT。未定位到 canvas 时都走截图兜底。
    const inflightLimit = () => (useScreenshotSource || overlayActive || canvasHidden || !canvasTarget ? FRAME_INFLIGHT : CANVAS_INFLIGHT)

    /**
     * 帧几何同步：canvas 源抓到的帧只含游戏 iframe 那块 canvas（实测 440×841，视口是 440×956），
     * 并不覆盖整屏。这里把 canvas 矩形换算到主 frame 视口坐标并广播给前端，前端据此把帧画到
     * 正确位置（画面不再拉伸，点击坐标随之对齐）；截图源/无法换算时按整屏广播。
     */
    let canvasOffsetCache: { frame: any; key: string; x: number; y: number; w: number; h: number } | null = null
    let mainVpCache = { at: 0, vw: 0, vh: 0 }
    let lastGeomKey = ''
    let geomChain: Promise<void> = Promise.resolve()
    const mainViewport = async (): Promise<{ vw: number; vh: number } | null> => {
      if (mainVpCache.vw > 0 && Date.now() - mainVpCache.at < 1000) return mainVpCache
      try {
        const r = await session!.page.evaluate(() => ({ vw: window.innerWidth, vh: window.innerHeight })) as { vw: number; vh: number }
        if (r && r.vw > 0 && r.vh > 0) mainVpCache = { at: Date.now(), vw: r.vw, vh: r.vh }
      } catch { /* 导航瞬间 evaluate 失败，沿用旧值 */ }
      return mainVpCache.vw > 0 ? mainVpCache : null
    }
    const syncFrameGeom = async (source: 'canvas' | 'screenshot', grab?: CanvasGrab): Promise<void> => {
      const mv = await mainViewport()
      if (!mv || sessionDead) return
      let geom: FrameGeom
      if (source === 'canvas' && grab?.rect && grab?.vp && grab.frame) {
        const frame = grab.frame
        const rc = grab.rect
        let ox = 0
        let oy = 0
        if (frame !== session!.page.mainFrame()) {
          // 跨域 iframe 也能取到 iframe 元素；boundingBox 坐标相对主 frame 视口
          const key = `${grab.vp.vw}x${grab.vp.vh}:${Math.round(rc.x)},${Math.round(rc.y)},${Math.round(rc.w)},${Math.round(rc.h)}:${mv.vw}x${mv.vh}`
          if (!canvasOffsetCache || canvasOffsetCache.frame !== frame || canvasOffsetCache.key !== key) {
            let x = 0
            let y = 0
            let w = 0
            let h = 0
            try {
              const el = await frame.frameElement()
              const bb = await el.boundingBox()
              await el.dispose?.().catch(() => {})
              if (bb) { x = bb.x; y = bb.y; w = bb.width; h = bb.height }
            } catch { /* 取不到偏移时退回整屏相对坐标（旧行为） */ }
            canvasOffsetCache = { frame, key, x, y, w, h }
          }
          if (canvasOffsetCache && canvasOffsetCache.frame === frame) {
            ox = canvasOffsetCache.x
            oy = canvasOffsetCache.y
          }
        }
        geom = { x: ox + rc.x, y: oy + rc.y, w: rc.w, h: rc.h, vw: mv.vw, vh: mv.vh }
        // 记录主视口里的 canvas 矩形与宿主 iframe 盒子，供覆盖层检测判断「该位置最上层是否还是游戏本体」
        const isIframe = frame !== session!.page.mainFrame()
        lastCanvasInfo = {
          rect: { x: geom.x, y: geom.y, w: geom.w, h: geom.h },
          frameBox: isIframe && canvasOffsetCache && canvasOffsetCache.frame === frame
            ? { x: canvasOffsetCache.x, y: canvasOffsetCache.y, w: canvasOffsetCache.w, h: canvasOffsetCache.h }
            : undefined,
          url: session!.page.url(),
        }
      } else {
        geom = { x: 0, y: 0, w: mv.vw, h: mv.vh, vw: mv.vw, vh: mv.vh }
      }
      const key = `${Math.round(geom.x)},${Math.round(geom.y)},${Math.round(geom.w)},${Math.round(geom.h)}@${geom.vw}x${geom.vh}`
      if (key === lastGeomKey) return
      lastGeomKey = key
      setFrameGeom(run.id, deviceIdx, geom)
      // canvas 几何变化（进游戏/旋转/布局变化）后旧底图与新矩形不再匹配：下一帧广播前必须强制刷新底图
      if (source === 'canvas') needBaseBeforeCanvas = true
      // 几何变化打一条日志（切帧源/布局变化时才出现），方便对照点击偏移是否已对齐
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'info', type: 'frame_source',
        text: `帧几何：${Math.round(geom.w)}×${Math.round(geom.h)} @ (${Math.round(geom.x)},${Math.round(geom.y)}) / 视口 ${geom.vw}×${geom.vh}（${source}）`,
      })
    }
    /** 串行排队：通常只是一次内存比较，几何变化时才查 iframe 偏移并广播 */
    const enqueueFrameGeom = (source: 'canvas' | 'screenshot', grab?: CanvasGrab): Promise<void> => {
      geomChain = geomChain.then(() => syncFrameGeom(source, grab)).catch(() => {})
      return geomChain
    }

    /**
     * 主页面 DOM 覆盖层检测：在 canvas 矩形内均匀采样若干点，用 elementsFromPoint 看最上层元素
     * 是否仍是游戏本体（iframe 或主 frame 的 canvas）。登录框/活动弹窗/loading 遮罩等压在上面时
     * 采样点被别的元素挡住，命中比例升高 → 临时切整屏截图；覆盖层消失（连续两次未命中）再恢复 canvas。
     * 同时检查游戏宿主是否还在 DOM 里，退出游戏/路由切换后清空状态避免卡在覆盖层模式。
     */
    const checkOverlayOnce = async (): Promise<void> => {
      const info = lastCanvasInfo
      if (overlayChecking || sessionDead || useScreenshotSource || frameMode === 'paused' || !info) return
      if (session!.page.url() !== info.url) {
        // 主 frame 导航后旧 canvas/iframe 已失效：清空几何，等待新 canvas 帧重新建立
        lastCanvasInfo = null
        overlayLastHit = false
        overlayConsec = 0
        canvasHidden = false
        canvasHiddenNote = ''
        if (overlayActive) {
          overlayActive = false
          sameFrames = 0
          currentFps = fpsCap()
          stopFrameTimer()
          scheduleFrame()
        }
        return
      }
      overlayChecking = true
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        const p = session!.page.evaluate((arg: {
          rect: { x: number; y: number; w: number; h: number }
          frameBox: { x: number; y: number; w: number; h: number } | null
        }) => {
          const same = (el: Element, b: { x: number; y: number; w: number; h: number }) => {
            const r = el.getBoundingClientRect()
            return Math.abs(r.left - b.x) <= 6 && Math.abs(r.top - b.y) <= 6 && Math.abs(r.width - b.w) <= 8 && Math.abs(r.height - b.h) <= 8
          }
          const box = arg.frameBox || arg.rect
          const hosts = Array.from(document.querySelectorAll(arg.frameBox ? 'iframe' : 'canvas')) as HTMLElement[]
          const exists = hosts.some(el => same(el, box))
          if (!exists) return { covered: 0, total: 0, exists: false }
          const cols = 4
          const rows = 6
          let covered = 0
          let total = 0
          for (let i = 0; i < cols; i++) {
            for (let j = 0; j < rows; j++) {
              const x = arg.rect.x + arg.rect.w * (0.12 + 0.76 * (i + 0.5) / cols)
              const y = arg.rect.y + arg.rect.h * (0.1 + 0.8 * (j + 0.5) / rows)
              if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue
              total++
              const stack = document.elementsFromPoint(x, y)
              const top = stack[0]
              const ok = !!top && top.tagName === (arg.frameBox ? 'IFRAME' : 'CANVAS') && same(top, box)
              if (!ok) covered++
            }
          }
          return { covered, total, exists: true }
        }, { rect: info.rect, frameBox: info.frameBox || null }) as Promise<{ covered: number; total: number; exists: boolean }>
        const r = await Promise.race([
          p,
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 600) }),
        ])
        if (!r || sessionDead) return
        if (!r.exists) {
          // 游戏 iframe/canvas 已从主页面移除（退出游戏/路由切换）：清掉覆盖层状态，交给常规 canvas 探测
          lastCanvasInfo = null
          overlayLastHit = false
          overlayConsec = 0
          canvasHidden = false
          canvasHiddenNote = ''
          if (overlayActive) {
            overlayActive = false
            sameFrames = 0
            currentFps = fpsCap()
            stopFrameTimer()
            scheduleFrame()
          }
          return
        }
        // 24 个采样点里 ≥2 个被盖住（约 8% 面积）即视为存在覆盖层；连续两次同结果才切换，避免动画抖动
        const hit = r.covered >= 2
        if (hit === overlayLastHit) overlayConsec++
        else { overlayLastHit = hit; overlayConsec = 1 }
        if (overlayConsec >= 2 && hit !== overlayActive) {
          overlayActive = hit
          if (!hit) needBaseBeforeCanvas = true
          emitEvent(run, dr, deviceIdx, {
            ts: Date.now(), level: 'info', type: 'frame_source',
            text: hit
              ? `主页面 DOM 覆盖层出现（${r.covered}/${r.total} 个采样点被遮挡）：实时帧临时切为整屏截图，覆盖层消失后恢复 canvas`
              : '主页面 DOM 覆盖层已消失：恢复页内 canvas 取帧（先刷新底图）',
          })
          sameFrames = 0
          currentFps = fpsCap()
          stopFrameTimer()
          scheduleFrame()
        }
      } catch { /* 导航/关闭瞬间 evaluate 失败，下一轮再查 */ }
      finally {
        if (timer) clearTimeout(timer)
        overlayChecking = false
      }
    }

    const SHORT_URL = (u: string) => (u.replace(/^https?:\/\//, '').split('?')[0].slice(0, 60) || 'about:blank')

    /**
     * 在所有 frame 里找游戏主 canvas 取 JPEG/PNG base64（游戏常嵌在 iframe 里，故遍历 frame）。
     * 已定位 canvasTarget 时只问它；否则按 CANVAS_PROBE_MS 限流全量探测，其余帧直接返回 no-canvas 走截图兜底。
     */
    const grabCanvasData = async (): Promise<CanvasGrab> => {
      const page = session?.page
      if (!page) return { status: 'no-canvas', reason: 'no page' }
      const mime = FRAME_FORMAT === 'png' ? 'image/png' : FRAME_FORMAT === 'webp' ? 'image/webp' : 'image/jpeg'
      const quality = mime === 'image/png' ? undefined : FRAME_QUALITY / 100
      const evalFrame = async (frame: any, timeoutMs = 3500): Promise<{ r: CanvasGrab; ms: number; err?: string }> => {
        const t0 = Date.now()
        let timer: any
        try {
          const res = await Promise.race([
            frame.evaluate(
              ([t, q]: any) => (window as any).__gtGrabCanvasFrame?.(t, q) ?? null,
              [mime, quality] as any,
            ),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`evaluate timeout ${timeoutMs}ms`)), timeoutMs) }),
          ]) as any
          clearTimeout(timer)
          // 兼容三种返回：新版结构化对象 { status, data } / 旧版纯 base64 字符串 / 过渡版字段名 b64
          const rawRes: any = res
          const dataStr = typeof rawRes?.data === 'string'
            ? rawRes.data
            : (typeof rawRes?.b64 === 'string' ? rawRes.b64 : undefined)
          const r: CanvasGrab = typeof res === 'string'
            ? { status: 'ok', data: res }
            : (rawRes && typeof rawRes === 'object' ? { ...rawRes, data: dataStr } : { status: 'no-canvas' })
          if (r.status === 'ok' && !r.data) { r.status = 'error'; r.reason = 'ok 状态但缺少 data 字段' }
          return { r, ms: Date.now() - t0 }
        } catch (e: any) {
          clearTimeout(timer)
          return { r: { status: 'frame-error', reason: String(e?.message || e) }, ms: Date.now() - t0, err: String(e?.message || e) }
        }
      }
      const usable = (r: CanvasGrab) => r.status === 'ok' && typeof r.data === 'string' && r.data.length > 2000

      // 已定位 canvas 所在 frame：只问它，避免每帧都遍历全部 frame
      if (canvasTarget) {
        if (canvasTarget.isDetached?.()) {
          canvasTarget = null
        } else {
        const { r } = await evalFrame(canvasTarget)
        if (usable(r)) return { ...r, frame: canvasTarget }
        // blank / dom-overlay 都是该 frame 的明确答复（canvas 还在，只是本帧没内容或在加载层下面），
        // 保留 canvasTarget 下一帧继续只问它；error 才视为 canvas 不可用
        if (r.status === 'blank' || r.status === 'dom-overlay' || r.status === 'error') return r
          // frame 已重载/页面跳转：重新全量探测（立即，不受限流）
          canvasTarget = null
          lastCanvasProbeAt = 0
        }
      }

      const now = Date.now()
      if (now - lastCanvasProbeAt < CANVAS_PROBE_MS) return { status: 'no-canvas' }
      lastCanvasProbeAt = now
      const frames = page.frames()
      const timed: string[] = []
      let best: CanvasGrab = { status: 'no-canvas' }
      let bestFrame: any = null
      let bestLen = 0
      for (const frame of frames) {
        const { r, ms } = await evalFrame(frame)
        if (usable(r)) {
          if (!best.data || (r.data as string).length > bestLen) { best = r; bestFrame = frame; bestLen = (r.data as string).length }
        } else if (r.status !== 'ok' && r.status !== 'no-canvas' && best.status === 'no-canvas') {
          best = r
        }
        const url = SHORT_URL(frame.url())
        const extra = r.count !== undefined
          ? ` canvas=${r.count}${r.sample ? ` [${r.sample}]` : ''}${r.tags ? ` img=${r.tags.img} svg=${r.tags.svg} video=${r.tags.video} iframe=${r.tags.iframe}` : ''}`
          : (r.status === 'ok' ? ` ${r.w}x${r.h} ${r.data?.length || 0}b` : '')
        const errNote = r.status === 'frame-error' && r.reason ? ` (${r.reason.slice(0, 80)})` : ''
        timed.push(`${url} ${r.status}${extra}${errNote}${ms >= 100 ? ` ${ms}ms` : ''}`)
      }
      if (bestFrame) {
        canvasTarget = bestFrame
        return { ...best, frame: bestFrame }
      }
      // 探测诊断：最多每 15s 上报一次，用来确认为什么找不到 canvas（frames 列表 / 标签计数 / 耗时）
      if (now - canvasDiagAt > 15_000) {
        canvasDiagAt = now
        emitEvent(run, dr, deviceIdx, {
          ts: now, level: 'info', type: 'canvas_probe',
          text: `canvas 探测（${frames.length} 个 frame）：${timed.join(' | ')}`,
        })
      }
      // 有 frame 的 evaluate 直接抛错（跨域 iframe / 已卸载）而其余 frame 都没有 canvas
      if (best.status === 'no-canvas' && timed.some(x => x.includes('frame-error'))) {
        const errFrame = timed.find(x => x.includes('frame-error'))!
        return { status: 'frame-error', reason: errFrame }
      }
      return best
    }

    const fallbackToScreenshot = (reason: string) => {
      if (useScreenshotSource) return
      useScreenshotSource = true
      canvasTarget = null
      canvasHidden = false
      canvasHiddenNote = ''
      canvasRetryAt = Date.now() + CANVAS_RETRY_MS
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'warn', type: 'frame_source',
        text: `页内 canvas 取帧不可用（${reason}），已回退为 CDP 截图；${CANVAS_RETRY_MS / 1000}s 后自动重试`,
      })
    }

    /** 回退后的重试：冷却期满由单路尝试一次 canvas，成功则恢复，失败再等一个冷却周期 */
    const retryCanvasSource = async (): Promise<CanvasGrab | null> => {
      canvasRetryAt = Date.now() + CANVAS_RETRY_MS
      lastCanvasProbeAt = 0
      const grab = await grabCanvasData()
      if (grab.status === 'ok' && grab.data) {
        useScreenshotSource = false
        canvasFailStreak = 0
        canvasHidden = false
        canvasHiddenNote = ''
        canvasRetryAt = 0
        canvasSizeNote = grab.w && grab.h ? ` ${grab.w}x${grab.h}` : ''
        canvasVia = grab.via || ''
        emitEvent(run, dr, deviceIdx, {
          ts: Date.now(), level: 'info', type: 'frame_source',
          text: `页内 canvas 取帧已恢复${canvasSizeNote}`,
        })
        return grab
      }
      return null
    }

    /**
     * 发起一帧抓取（异步，不阻塞调度）：多路在途，后发先至时只应用序号最新的一帧。
     * 帧源优先页内 canvas toDataURL，不可用时回退 CDP captureScreenshot。
     * 入队前和出队后各查一次输入保护窗口：短手势仍停抓，持续 drag 不阻断。
     */
    const grabFrame = () => {
      frameTimer = null
      if (sessionDead || !session || frameMode === 'paused') return
      if (inflightFrames >= inflightLimit()) return
      if (isInputActive(run.id, deviceIdx)) {
        // 输入手势进行中暂停发起：固定 50ms 轮询而非立即重排，避免空转
        frameTimer = scope.trackTimer(setTimeout(grabFrame, 50))
        return
      }
      const seq = ++frameSeq
      inflightFrames++
      lastDispatchAt = Date.now()
      const captureCdp = session.captureCdp
      // 截图在独立 CDP 会话上并发，不进输入队列：输入指令不再被编码阻塞
      void (async () => {
        try {
          // 闭包执行时帧模式可能已被观看者逻辑改成 paused，读当前值而非进入时的窄化结果
          if (sessionDead || isFramePaused() || isInputActive(run.id, deviceIdx)) return
          const startedAt = Date.now()
          let data: string | undefined
          // 本帧实际帧源：canvas 探测不到时即使未回退，该帧也是截图兜底，诊断文案要如实反映
          let actualSource: 'canvas' | 'screenshot' = 'screenshot'
          /** 本帧 canvas 抓取结果（仅 canvas 源成功时有值），供帧几何换算用 */
          let geomGrab: CanvasGrab | undefined
          if (!useScreenshotSource && !overlayActive) {
            const grab = await grabCanvasData()
            data = grab.data
            // 覆盖层检测可能在 evaluate 期间把帧源切到整屏截图：本帧丢弃 canvas 结果，改走下方截图路径
            if (overlayActive) data = undefined
            // 从隐藏态恢复前先要求连续 2 帧有效：本帧先记一次有效数，仍按截图发（holdHidden），下一帧再切回
            let holdHidden = false
            if (data && canvasHidden) {
              if (canvasVisibleStreak < 1) {
                canvasVisibleStreak++
                data = undefined
                holdHidden = true
              } else {
                canvasVisibleStreak = 0
              }
            }
            if (data) {
              actualSource = 'canvas'
              geomGrab = grab
              canvasFailStreak = 0
              // 帧内 canvas 恢复有效画面（loading 页消失 / 覆盖层关闭 / 黑帧结束）：回到 canvas 取帧
              if (canvasHidden) {
                const note = canvasHiddenNote
                canvasHidden = false
                canvasHiddenNote = ''
                emitEvent(run, dr, deviceIdx, {
                  ts: Date.now(), level: 'info', type: 'frame_source',
                  text: `页内 canvas 已恢复有效画面（此前：${note || '不可见'}）：切回 canvas 取帧，几何变化时先刷新底图`,
                })
                sameFrames = 0
                currentFps = Math.max(currentFps, fpsCap())
              }
              canvasSizeNote = grab.w && grab.h ? ` ${grab.w}x${grab.h}` : ''
              canvasVia = grab.via || ''
              if (grab.via === 'dataurl') canvasSyncHits++
              // Worker 状态变化时播报一次（ok=生效；否则给出不可用原因，用来判断是不是 iframe CSP 拦截）
              if (grab.wdiag && grab.wdiag !== canvasWorkerDiagLogged) {
                canvasWorkerDiagLogged = grab.wdiag
                const ok = grab.via === 'worker'
                emitEvent(run, dr, deviceIdx, {
                  ts: Date.now(), level: ok ? 'info' : 'warn', type: 'frame_source',
                  text: ok
                    ? 'canvas Worker 生效：JPEG 编码/转码都在 Worker 线程（OffscreenCanvas）'
                    : `canvas Worker 未生效（${grab.wdiag}），退回 ${grab.via === 'blob' ? 'toBlob' : '同步 toDataURL'} 编码`,
                })
              }
            } else if (holdHidden) {
              // 隐藏态恢复确认中：本帧仍用整屏截图，下一帧继续验证
            } else if (grab.status === 'dom-overlay' || grab.status === 'blank') {
              canvasVisibleStreak = 0
              // canvas 仍在但本帧没有可见内容：iframe 内 DOM 加载页/弹窗压在画布上（dom-overlay），
              // 或 canvas 还是纯色/近黑的空画面（blank，引擎尚未画出第一帧/场景转场）。
              // 这类 canvas 帧会盖掉 DOM 加载页或直接呈现黑屏，本帧改用整屏截图显示页面真实内容，
              // 不计数失败、不触发回退冷却；下一帧继续探测 canvas，恢复有效画面后自动切回。
              const note = grab.status === 'dom-overlay'
                ? `页内 DOM 覆盖层（${grab.overlay?.covered ?? 0}/${grab.overlay?.total ?? 0} 个采样点被遮挡）`
                : '页内 canvas 为空白画面（loading/转场）'
              if (!canvasHidden || canvasHiddenNote !== note) {
                canvasHidden = true
                canvasHiddenNote = note
                emitEvent(run, dr, deviceIdx, {
                  ts: Date.now(), level: 'info', type: 'frame_source',
                  text: `${note}：临时改用整屏截图（loading/弹窗原样显示），画面恢复后自动切回 canvas`,
                })
                sameFrames = 0
                currentFps = Math.max(currentFps, fpsCap())
              }
            } else if (grab.status === 'error') {
              // canvas 存在但取帧报错（典型：跨域图片污染），连续 3 次回退截屏
              if (++canvasFailStreak >= 3) {
                const size = grab.w && grab.h ? ` ${grab.w}x${grab.h}` : ''
                fallbackToScreenshot(`canvas 存在但取帧失败（${grab.status}${size}${grab.reason ? `: ${grab.reason}` : ''}）`)
              }
            } else {
              // no-canvas / frame-error：页面尚未渲染出游戏 canvas（加载/登录阶段常态），本帧直接走截屏兜底，不回退
              canvasHidden = false
              canvasHiddenNote = ''
              canvasVisibleStreak = 0
            }
          } else if (canvasRetryAt && Date.now() >= canvasRetryAt) {
            // 回退冷却期满：单路重试 canvas，成功即恢复（避免跨域污染这类一次性误判永久锁死）
            const grab = await retryCanvasSource()
            data = grab?.data
            if (data) { actualSource = 'canvas'; geomGrab = grab || undefined }
          }
          if (!data) {
            const shot = await captureCdp.send('Page.captureScreenshot', {
              // fromSurface=false 时按页面视图抓帧，多 Context 下不会抓到白帧；
              // fromSurface=true 走合成器 surface，GPU 路径下更快（可用 NUXT_FRAME_FROM_SURFACE 切换）。
              format: FRAME_FORMAT, quality: FRAME_QUALITY, fromSurface: FRAME_FROM_SURFACE, captureBeyondViewport: false,
              optimizeForSpeed: true,
              ...(frameClip ? { clip: frameClip } : {}),
            }) as { data?: string }
            data = shot.data
          }
          // 抓帧往返耗时（canvas 路径为 evaluate 往返含页内编码，截图路径含 Chrome 编码与传输）
          const cdpMs = Date.now() - startedAt
          if (data && !sessionDead) {
            // 并发抓帧可能后发先至：只应用序号更新的一帧，旧帧直接丢弃
            if (seq <= lastAppliedSeq) return
            lastAppliedSeq = seq
            // 覆盖层刚出现：丢弃已抓到的 canvas 帧（下一帧改走整屏截图），避免弹窗被 canvas 多盖一帧
            if (actualSource === 'canvas' && overlayActive) return
            // 帧几何同步：canvas 帧矩形变化 / 切帧源时广播给前端，修正整屏拉伸与点击坐标偏移
            // （排在本帧广播之前 await，保证前端拿到首帧时几何已就位）
            await enqueueFrameGeom(actualSource, geomGrab)
            // 首次进游戏/切回 canvas/几何变化/覆盖层消失：先抓一张新底图再广播首帧，
            // 保证前端拿到 canvas 帧时顶部 DOM 底图已经就位（不出现黑带或旧弹窗残影）
            if (actualSource === 'canvas' && needBaseBeforeCanvas) {
              needBaseBeforeCanvas = false
              await captureBaseNow(true)
            }
            const buf = Buffer.from(data, 'base64')
            // 内容变化驱动：连续 3 帧一致视为静止并降频，任一帧不同立刻升到上限。
            // 以画面实际变化为准，游戏渲染 60fps 但画面静止时不会白抓。
            const h = frameHash(buf)
            const floor = frameMode === 'active' ? ACTIVE_MIN_FPS : SPARSE_FPS
            if (h === lastFrameHash) {
              // 静止降频但不低于 floor：有观看者时保底 ACTIVE_MIN_FPS，避免 2fps 的 500ms 盲区
              if (++sameFrames >= 3) currentFps = Math.max(floor, currentFps / 1.5)
            } else {
              // 画面一变就直接拉满：原来从静止按 1.5x 逐帧爬升，或起始只跑 FRAME_FPS(10)，
              // 动画/特效开头的几帧（轨迹、粒子、弹窗）还没爬到满速就已经播完了
              sameFrames = 0
              currentFps = frameMode === 'active' ? fpsCap() : SPARSE_FPS
            }
            lastFrameHash = h
            captureMs = Date.now() - startedAt
            if (!statsWindowAt) statsWindowAt = Date.now()
            statsFrames++
            statsMs += captureMs
            statsCdpMs += cdpMs
            if (statsFrames >= 20) {
              const elapsed = Math.max(1, Date.now() - statsWindowAt)
              const viaLabel = canvasVia === 'worker' ? 'worker' : canvasVia === 'blob' ? 'toBlob' : canvasVia === 'dataurl' ? '同步' : ''
              const viaNote = `${viaLabel ? ` · 编码=${viaLabel}` : ''}${canvasSyncHits ? `（同步降级 ${canvasSyncHits} 次）` : ''}`
              emitEvent(run, dr, deviceIdx, {
                ts: Date.now(), level: 'info', type: 'frame_stats',
                text: `抓帧诊断（${actualSource}${actualSource === 'canvas' ? canvasSizeNote + viaNote : ''}）：平均 ${Math.round(statsMs / statsFrames)}ms/张（CDP 往返 ${Math.round(statsCdpMs / statsFrames)}ms），实际吞吐约 ${Math.round((statsFrames * 1000) / elapsed)}fps`,
              })
              statsFrames = 0
              statsMs = 0
              statsCdpMs = 0
              statsWindowAt = 0
              canvasSyncHits = 0
            }
            recorder?.push(buf, true)
          }
        } catch { /* 导航瞬间 captureScreenshot 可能失败，下一轮重试 */ }
        finally { inflightFrames--; scheduleFrame() }
      })()
      // 立即按帧率节奏排入下一路，让两路抓帧在途重叠（读回/编码流水线）
      scheduleFrame()
    }

    // 串行化帧模式切换：两个订阅事件接连到达时，后一次按最新 viewers 重算。
    let switchChain: Promise<void> = Promise.resolve()
    const applyFrameMode = (): Promise<void> => {
      switchChain = switchChain.then(async () => {
        if (sessionDead || !session) return
        const desired: typeof frameMode = viewers > 0 ? 'active' : (recording ? 'sparse' : 'paused')
        if (desired === frameMode && !!frameTimer === (desired !== 'paused')) return
        frameMode = desired
        stopFrameTimer()
        if (desired !== 'paused') {
          currentFps = desired === 'active' ? FRAME_FPS : SPARSE_FPS
          sameFrames = 0
          captureMs = 0
          scheduleFrame()
        }
        emitEvent(run, dr, deviceIdx, {
          ts: Date.now(), level: 'info', type: 'frame_mode',
          text: `帧策略：${desired === 'active' ? `自适应 ${ACTIVE_MIN_FPS}~${fpsCap()}fps ${FRAME_FORMAT.toUpperCase()} ${effDpr(device)}x` : desired === 'sparse' ? `稀疏 ${SPARSE_FPS}fps（无观看者，保留录屏）` : '暂停（无观看者且未录制）'}`,
        })
      }).catch((e: any) => {
        console.error(`[frame] 切换帧策略失败 run=${runId} idx=${deviceIdx}: ${e?.message || e}`)
      })
      return switchChain
    }

    // 无人观看留 15s 宽限，避免切标签页时反复切换抓帧档位。
    const scheduleIdle = () => {
      if (idleTimer) clearTimeout(idleTimer)
      if (viewers > 0 || frameMode === 'paused') return
      idleTimer = scope.trackTimer(setTimeout(() => {
        idleTimer = null
        void applyFrameMode()
      }, IDLE_GRACE_MS))
    }
    const handleViewers = (p: { runId: string; deviceIdx: number; count: number }) => {
      viewers = p.count
      if (p.count > 0 && idleTimer) { clearTimeout(idleTimer); idleTimer = null }
      if (p.count === 0) { scheduleIdle(); return }
      void applyFrameMode()
    }
    scope.subscribe<'viewer'>(viewerTopic(runId, deviceIdx), handleViewers)

    scheduleFrame()
    if (viewers === 0) scheduleIdle()

    attachCollectors(run, dr, deviceIdx, session.page)
    // 用 commit 而非 domcontentloaded：远程站点慢时不必等整页 DOM 就绪，
    // 页面尽早开始加载/推帧，后续 waitReady 步骤会等 DOM 真正可用。
    // 单次导航偶发「请求挂着不 commit」，多次短超时重试比一次长等待更容易恢复。
    await gotoWithRetry(session.page, game.url, (attempt, err, ms) => {
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'warn', type: 'navigate',
        text: `导航第 ${attempt} 次 ${ms}ms 未 commit，重试：${err instanceof Error ? err.message : String(err)}`,
      })
    })

    const actual = await session.page.evaluate(() => {
      const vv = window.visualViewport
      return {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio,
        visualScale: vv?.scale || 1,
        pageX: (vv as any)?.pageLeft ?? (vv as any)?.pageX ?? window.scrollX,
        pageY: (vv as any)?.pageTop ?? (vv as any)?.pageY ?? window.scrollY,
      }
    })
    // innerWidth 在 commit 后可能是布局视口（980×2130，meta viewport 尚未生效），
    // 也可能是可视视口（440×956）。统一换算成可视视口，实测值才稳定可比。
    const visualWidth = Math.round(actual.width * actual.visualScale)
    const visualHeight = Math.round(actual.height * actual.visualScale)
    dr.actualViewport = { width: visualWidth, height: visualHeight, dpr: actual.dpr }
    const configured = device.descriptor.viewport
    const capped = effDpr(device)
    const capNote = capped < (device.descriptor.deviceScaleFactor || 1) ? `（DPR 上限 ${capped}x）` : ''
    const layoutNote = (visualWidth !== actual.width || visualHeight !== actual.height)
      ? `（布局 ${actual.width}×${actual.height}）`
      : ''
    emitEvent(run, dr, deviceIdx, {
      ts: Date.now(), level: 'info', type: 'viewport',
      text: `配置 ${configured.width}×${configured.height} @${capped}x${capNote} ｜ 实测 ${visualWidth}×${visualHeight} @${actual.dpr}x${layoutNote}`,
    })

    // 实时帧按 frameDprCap 降采样：clip 坐标用布局视口，scale 乘以 DPR 比例，
    // 输出像素 = innerWidth × visualScale × liveDpr，静态截图/录屏仍用全 DPR。
    const liveDpr = frameDpr(device)
    dr.liveDpr = liveDpr
    // visualViewport 缺失且 innerWidth 是布局视口时不能用 clip，否则会截出比全分辨率更大的图
    if (liveDpr < actual.dpr && (actual.visualScale < 0.99 || actual.width <= configured.width * 1.05)) {
      frameClip = {
        x: actual.pageX,
        y: actual.pageY,
        width: actual.width,
        height: actual.height,
        scale: actual.visualScale * (liveDpr / actual.dpr),
      }
      emitEvent(run, dr, deviceIdx, {
        ts: Date.now(), level: 'info', type: 'viewport',
        text: `实时帧降采样 ${actual.dpr}x → ${liveDpr}x（静态截图仍 ${capped}x）`,
      })
    }

    // 主页面 DOM 覆盖层轮询：弹窗/遮罩压在游戏画布上时临时切整屏截图，消失后先刷新底图再恢复 canvas
    scope.trackTimer(setInterval(() => { void checkOverlayOnce() }, OVERLAY_POLL_MS))

    // 底图定时刷新：canvas 帧不含主页面 DOM，低频截一张整屏 JPEG 垫底；
    // 内容没变不重发（captureBaseNow 内部按帧指纹去重），点击/输入后另有即时补刷。
    scope.trackTimer(setInterval(() => {
      if (sessionDead || frameMode === 'paused' || !canBaseCapture()) return
      // 无人观看但录制的稀疏档降到 5s 一次，减少后台编码开销
      const every = frameMode === 'active' || viewers > 0 ? BASE_REFRESH_MS : Math.max(BASE_REFRESH_MS, 5000)
      if (baseInflight || Date.now() - baseLastAt < every) return
      void captureBaseNow()
    }, 300))

    // 每 5s 被动采样一次网络延迟：只走 WS 内存通道，不写 RunRecord/磁盘
    let samplingNet = false
    const activeSession = session! // 此处 session 已创建；捕获非空引用供定时器闭包使用
    scope.trackTimer(setInterval(async () => {
      if (samplingNet || sessionDead || dr.status !== 'running') return
      samplingNet = true
      try {
        const s = await sampleNetLatency(activeSession.page)
        setNetLatency(runId, deviceIdx, s.ms, s.source)
      } finally { samplingNet = false }
    }, 5000))

    // 每 3s 采样页面 rAF 帧率：主 frame 与游戏 iframe 分别采样。游戏在跨域 iframe 里时有独立
    // 渲染线程，只采主 frame 会把游戏线程被取帧阻塞的卡顿完全掩盖。
    let samplingFps = false
    scope.trackTimer(setInterval(async () => {
      if (samplingFps || sessionDead || dr.status !== 'running') return
      samplingFps = true
      try {
        const sampleRaf = (frame: any) => frame.evaluate(() => new Promise<number>((resolve) => {
          let n = 0
          const t0 = performance.now()
          const tick = () => {
            n++
            const dt = performance.now() - t0
            if (dt < 1000) requestAnimationFrame(tick)
            else resolve((n * 1000) / dt)
          }
          requestAnimationFrame(tick)
        })) as Promise<number>
        const mainF = activeSession.page.mainFrame()
        const gameF = canvasTarget && !canvasTarget.isDetached?.() ? canvasTarget : null
        const wantGame = !!gameF && gameF !== mainF
        const [mainFps, gameFps] = await Promise.all([
          sampleRaf(mainF).catch(() => 0),
          wantGame ? sampleRaf(gameF).catch(() => 0) : Promise.resolve(0),
        ])
        if (!sessionDead) {
          emitEvent(run, dr, deviceIdx, {
            ts: Date.now(), level: 'info', type: 'page_fps',
            text: wantGame && gameFps
              ? `页面渲染帧率：主帧约 ${Math.round(mainFps)}fps｜游戏帧约 ${Math.round(gameFps)}fps（rAF 采样 1s）`
              : `页面渲染帧率：约 ${Math.round(mainFps)}fps（rAF 采样 1s）`,
          })
        }
      } catch { /* 页面导航/关闭瞬间采样可能失败，忽略 */ }
      finally { samplingFps = false }
    }, 3000))

    // GPU/抓帧探针：每 15s 测量一次 CDP 控制往返 + 页内 WebGL 读回/toDataURL 成本，
    // 用于区分 captureScreenshot 的固定开销到底花在传输、GPU 读回还是截图管线。
    let probing = false
    let probeCount = 0
    scope.trackTimer(setInterval(async () => {
      if (probing || sessionDead || dr.status !== 'running' || probeCount >= 6) return
      probing = true
      probeCount++
      try {
        const t0 = Date.now()
        await session!.captureCdp.send('Runtime.evaluate', { expression: '1+1', returnByValue: true })
        const cdpRttMs = Date.now() - t0
        const p = await activeSession.page.evaluate(() => {
          const c = document.createElement('canvas')
          c.width = 780
          c.height = 1688
          const gl = c.getContext('webgl2', { preserveDrawingBuffer: true }) as WebGL2RenderingContext | null
          if (!gl) return null
          const g = gl
          g.clearColor(0.5, 0.2, 0.8, 1)
          g.clear(g.COLOR_BUFFER_BIT)
          g.finish()
          const ext = g.getExtension('WEBGL_debug_renderer_info')
          const renderer = ext ? String(g.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(g.getParameter(g.RENDERER))
          const read = (w: number, h: number) => {
            const buf = new Uint8Array(w * h * 4)
            const t = performance.now()
            g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, buf)
            g.finish()
            return performance.now() - t
          }
          const smallReadMs = read(1, 1)
          const fullReadMs = read(c.width, c.height)
          const t = performance.now()
          const url = c.toDataURL('image/jpeg', 0.78)
          const toDataUrlMs = performance.now() - t
          return { renderer, smallReadMs, fullReadMs, toDataUrlMs, dataUrlKB: Math.round(url.length / 1024) }
        })
        if (p && !sessionDead) {
          // 并发探针：单次抓帧 vs 两路并发抓帧的总耗时，判断 Chrome 是否能把截图流水线重叠
          const capOpts = {
            format: FRAME_FORMAT, quality: FRAME_QUALITY, fromSurface: FRAME_FROM_SURFACE,
            captureBeyondViewport: false, optimizeForSpeed: true,
            ...(frameClip ? { clip: frameClip } : {}),
          }
          const capT1 = Date.now()
          await session!.captureCdp.send('Page.captureScreenshot', capOpts)
          const singleCapMs = Date.now() - capT1
          const capT2 = Date.now()
          await Promise.all([
            session!.captureCdp.send('Page.captureScreenshot', capOpts),
            session!.captureCdp.send('Page.captureScreenshot', capOpts),
          ])
          const doubleCapMs = Date.now() - capT2
          emitEvent(run, dr, deviceIdx, {
            ts: Date.now(), level: 'info', type: 'gpu_probe',
            text: `GPU 探针：CDP 控制往返 ${cdpRttMs}ms｜WebGL 读回 1×1 ${Math.round(p.smallReadMs)}ms、780×1688 ${Math.round(p.fullReadMs)}ms｜toDataURL ${Math.round(p.toDataUrlMs)}ms(${p.dataUrlKB}KB)｜抓帧单发 ${singleCapMs}ms / 双并发 ${doubleCapMs}ms｜renderer=${p.renderer}`,
          })
        }
      } catch { /* 探针失败忽略 */ }
      finally { probing = false }
    }, 15000))

    const doc = parseYaml(testCase.yaml) as { timeout?: string | number; steps?: Record<string, any>[] }
    const ctx: StepContext = {
      game: { engine: game.engine, readyCondition: game.readyCondition },
      variables: dr.variables || {},
      defaultTimeout: parseDuration(doc.timeout, 60_000),
    }
    for (const step of doc.steps || []) {
      await runStep(step, run, dr, deviceIdx, session, device.descriptor.hasTouch, ctx)
    }

    const videoKey = await recorder.finish(artifactKey(runId, deviceIdx, 'video.mp4'))
    if (videoKey) dr.videoKey = videoKey
    dr.status = 'ok'
    emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'info', type: 'done', text: '设备运行完成' })
  } catch (err: any) {
    dr.status = 'failed'
    dr.error = err?.message || String(err)
    emitEvent(run, dr, deviceIdx, { ts: Date.now(), level: 'error', type: 'run_error', text: dr.error || '未知错误' })
    recorder?.abort()
  } finally {
    await scope.dispose()
    dr.finishedAt = Date.now()
    emitTopic<'status'>(statusTopic(runId), { runId, deviceIdx, status: dr.status })
    saveRun(run)
  }
}
