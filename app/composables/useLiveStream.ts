import type { RunEvent, DeviceStatus } from '#shared/types'

/**
 * 订阅单设备实时流：WebSocket 二进制帧（JPEG）→ ImageBitmap → canvas，
 * 同时接收事件 / 状态 JSON。发送接管指令用 sendTakeover。
 */
export function useLiveStream(
  runId: Ref<string>,
  deviceIdx: Ref<number>,
  /** 返回 canvas 内部固定像素尺寸（设备物理像素，受 DPR 上限约束，默认 3x）。传入后所有帧都缩放铺满，
   *  避免不同尺寸帧交替时反复重建 canvas 缓冲区导致文字闪烁。 */
  getBackingSize?: () => { width: number; height: number } | null,
) {
  const canvas = ref<HTMLCanvasElement | null>(null)
  const events = ref<RunEvent[]>([])
  const status = ref<DeviceStatus>('pending')
  /** 服务端持久化的横竖屏状态；新订阅会补发，避免页面刷新后本地状态漂移 */
  const landscape = ref(false)
  /** 是否已收到服务端旋转状态；未收到前使用运行记录里的值 */
  const landscapeSynced = ref(false)
  const connected = ref(false)
  /** 是否已画出过画面；用于区分「还没收到帧」与「跑完但无画面」 */
  const hasFrame = ref(false)
  /** 最近一次网络延迟采样（ms）与来源；null 表示暂无样本 */
  const netLatency = ref<number | null>(null)
  const netLatencySource = ref<'resource' | 'rtt' | 'none'>('none')
  let ws: WebSocket | null = null
  let url: string | null = null
  interface TakeoverResult { key?: string; text?: string }
  const pendingTakeovers = new Map<string, {
    resolve: (result: TakeoverResult) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()
  /** 配置命令的回执等待表（与 takeover 分开，回执消息类型不同） */
  const pendingCommands = new Map<string, {
    resolve: (result: { text?: string }) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()

  function settleTakeover(requestId: string, error?: string, key?: string, text?: string) {
    const pending = pendingTakeovers.get(requestId)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingTakeovers.delete(requestId)
    if (error) pending.reject(new Error(error))
    else pending.resolve({ key, text })
  }

  function settleCommand(requestId: string, error?: string, text?: string) {
    const pending = pendingCommands.get(requestId)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingCommands.delete(requestId)
    if (error) pending.reject(new Error(error))
    else pending.resolve({ text })
  }

  /**
   * 把位图画到 canvas（实时帧与静态兜底图共用）。
   * 优先用 bitmaprenderer 直接传输位图：3x 大图走 drawImage 会做一次全图拷贝 + GPU 纹理上传，
   * 操作者浏览器主线程被占用时，滑动/按键事件就会延迟。transferFromImageBitmap 是零拷贝路径。
   */
  let bitmapCtx: ImageBitmapRenderingContext | null = null
  let ctx2d: CanvasRenderingContext2D | null = null
  function paint(bmp: ImageBitmap) {
    const el = canvas.value
    if (!el) { bmp.close(); return }
    hasFrame.value = true
    // backing store 尺寸固定：所有帧都缩放铺满同一尺寸，
    // 不随帧尺寸重建画布，避免文字闪烁。
    const bs = getBackingSize?.()
    const tw = bs?.width || bmp.width
    const th = bs?.height || bmp.height
    if (el.width !== tw || el.height !== th) {
      el.width = tw
      el.height = th
    }
    if (!bitmapCtx && !ctx2d) {
      bitmapCtx = el.getContext('bitmaprenderer') || null
      if (!bitmapCtx) ctx2d = el.getContext('2d')
    }
    if (bitmapCtx) {
      bitmapCtx.transferFromImageBitmap(bmp)
    } else if (ctx2d) {
      ctx2d.imageSmoothingEnabled = true
      ctx2d.imageSmoothingQuality = 'high'
      ctx2d.drawImage(bmp, 0, 0, tw, th)
      bmp.close()
    } else {
      bmp.close()
    }
  }

  /**
   * 帧绘制序号：createImageBitmap 是异步解码，多帧同时到达时"谁先解完谁画"会造成
   * 旧帧解码完把新帧盖回去的竞态 —— 表现为画面/文字闪烁。
   * 每帧分配递增序号，绘制前校验是否为最新帧，过期帧直接丢弃。
   */
  let paintSeq = 0
  let decoding = false

  function drawFrame(blob: Blob) {
    // 背压：上一张还没解码完就丢掉当前帧。否则多路并发时解码任务堆积，
    // 主线程被占满，表现为滑动/输入延迟。画面少刷新一帧比整体卡顿更可接受。
    if (decoding) return
    decoding = true
    const seq = ++paintSeq
    createImageBitmap(blob).then((bmp) => {
      // 解码完成后若已有更新的帧到达，丢弃本帧，避免旧帧覆盖新帧导致闪烁
      if (seq !== paintSeq) { bmp.close(); return }
      paint(bmp)
    }).catch(() => {}).finally(() => { decoding = false })
  }

  /**
   * 静态兜底：用已落盘的截图 URL 画一帧底图。
   * 服务端末帧缓存丢失（如容器重建）或运行结束后首次打开时，
   * 保证设备墙不是纯黑，而是显示用例截图。
   */
  function drawStill(url: string) {
    const seq = ++paintSeq
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      createImageBitmap(img).then((bmp) => {
        if (seq !== paintSeq) { bmp.close(); return }
        paint(bmp)
      }).catch(() => {})
    }
    img.src = url
  }

  function connect() {
    if (!runId.value) return
    disconnect()
    landscapeSynced.value = false
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    url = `${proto}//${location.host}/_ws/stream`
    ws = new WebSocket(url)
    ws.binaryType = 'blob'
    ws.onopen = () => {
      connected.value = true
      ws?.send(JSON.stringify({ type: 'subscribe', runId: runId.value, deviceIdx: deviceIdx.value }))
    }
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data)
          if (msg.type === 'event') events.value.push(msg.event as RunEvent)
          if (msg.type === 'status') status.value = msg.status as DeviceStatus
          if (msg.type === 'net_latency') {
            netLatency.value = msg.ms
            netLatencySource.value = msg.source
          }
          if (msg.type === 'rotation') {
            landscape.value = !!msg.landscape
            landscapeSynced.value = true
          }
          if (msg.type === 'takeover_result') settleTakeover(msg.requestId, msg.ok ? undefined : (msg.error || '操作失败'), msg.key, msg.text)
          if (msg.type === 'command_result') settleCommand(msg.requestId, msg.ok ? undefined : (msg.error || '命令执行失败'), msg.text)
        } catch { /* 忽略非 JSON 控制消息 */ }
      } else {
        drawFrame(ev.data as Blob)
      }
    }
    ws.onclose = () => { connected.value = false }
    ws.onerror = () => { connected.value = false }
  }

  function disconnect() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try { ws.send(JSON.stringify({ type: 'unsubscribe', runId: runId.value, deviceIdx: deviceIdx.value })) } catch { /* noop */ }
      ws.close()
    }
    ws = null
    url = null
    connected.value = false
    hasFrame.value = false
    netLatency.value = null
    netLatencySource.value = 'none'
    for (const requestId of [...pendingTakeovers.keys()]) settleTakeover(requestId, '连接已断开')
    for (const requestId of [...pendingCommands.keys()]) settleCommand(requestId, '连接已断开')
  }

  /** 等待本路 WS 建连：批量操作可能在某一路尚未 OPEN 时触发，避免首窗口消息被静默丢弃 */
  function waitForConnection(timeoutMs = 3000): Promise<void> {
    if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const poll = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          clearInterval(poll); clearTimeout(timer); resolve()
        }
      }, 50)
      const timer = setTimeout(() => {
        clearInterval(poll)
        reject(new Error('画面未连接，请稍候'))
      }, timeoutMs)
    })
  }

  /** 发送需要 CDP 执行回执的接管指令，成功后调用方才更新 UI 状态 */
  async function sendAcknowledged(payload: {
    action: 'network' | 'rotate' | 'capture' | 'copy'
    mode?: 'normal' | 'weak' | 'offline'
    landscape?: boolean
  }, timeoutMessage: string): Promise<TakeoverResult> {
    await waitForConnection()
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('画面未连接，请稍候')
    const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
    return new Promise<TakeoverResult>((resolve, reject) => {
      const timer = setTimeout(() => settleTakeover(requestId, timeoutMessage), 5000)
      pendingTakeovers.set(requestId, { resolve, reject, timer })
      ws!.send(JSON.stringify({
        type: 'takeover', runId: runId.value, deviceIdx: deviceIdx.value,
        ...payload, requestId,
      }))
    })
  }

  /** 切换设备网络并等待服务端 CDP 执行回执 */
  function sendNetwork(mode: 'normal' | 'weak' | 'offline'): Promise<void> {
    return sendAcknowledged({ action: 'network', mode }, '网络切换超时').then(() => {})
  }

  /** 旋转设备窗口并等待服务端 CDP 执行回执 */
  function sendRotate(landscape: boolean): Promise<void> {
    return sendAcknowledged({ action: 'rotate', landscape }, '旋转超时').then(() => {})
  }

  /** 服务端 CDP 高清截图：返回落盘 key，避免前端 canvas 二次 JPEG 编码 */
  function sendCapture(): Promise<string> {
    return sendAcknowledged({ action: 'capture' }, '截图超时').then((result) => {
      if (!result.key) throw new Error('服务端未返回截图地址')
      return result.key
    })
  }

  /** 读取设备内选中文本：返回空串表示未选中任何可复制内容 */
  function sendCopy(): Promise<string> {
    return sendAcknowledged({ action: 'copy' }, '复制超时').then(result => result.text ?? '')
  }

  function sendTakeover(payload: {
    action: 'tap' | 'key' | 'keyDown' | 'keyUp' | 'keySync' | 'insertText'
      | 'swipe' | 'rotate' | 'network' | 'dragStart' | 'dragMove' | 'dragEnd'
    x?: number; y?: number; key?: string; pointerId?: number
    fromX?: number; fromY?: number; toX?: number; toY?: number
    landscape?: boolean
    mode?: 'normal' | 'weak' | 'offline'
    modifiers?: { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }
    repeat?: boolean
    text?: string
  }) {
    ws?.send(JSON.stringify({ type: 'takeover', runId: runId.value, deviceIdx: deviceIdx.value, ...payload }))
  }

  /**
   * 执行服务端配置的命令按钮：只传 commandId，表达式不会下发到前端。
   * 返回表达式求值结果（字符串/JSON），console.log 的输出走日志通道。
   */
  async function sendCommand(commandId: string, timeoutMs = 8000): Promise<string> {
    await waitForConnection()
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('画面未连接，请稍候')
    const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const result = await new Promise<{ text?: string }>((resolve, reject) => {
      const timer = setTimeout(() => settleCommand(requestId, '命令执行超时'), timeoutMs)
      pendingCommands.set(requestId, { resolve, reject, timer })
      ws!.send(JSON.stringify({
        type: 'run_command', runId: runId.value, deviceIdx: deviceIdx.value, commandId, requestId,
      }))
    })
    return result.text ?? ''
  }

  /**
   * 通知服务端手动结束本设备测试（配合 DSL manual 步骤）。
   * WS + HTTP 双通道：WS 断线/重连中时 HTTP 兜底，避免 runner 永远卡在 manual。
   */
  async function finish() {
    // WS 主通道（发得出去最好，服务端 publishFinish 有去重/幂等）
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'finish', runId: runId.value, deviceIdx: deviceIdx.value }))
    }
    // HTTP 兜底：同源请求，直达同一 Nitro 进程的全局 bus
    await $fetch(`/api/runs/${runId.value}/devices/${deviceIdx.value}/finish`, { method: 'POST' }).catch(() => {})
  }

  onMounted(connect)
  onUnmounted(disconnect)
  watch([runId, deviceIdx], connect)

  return { canvas, events, status, landscape, landscapeSynced, connected, hasFrame, netLatency, netLatencySource, sendTakeover, sendNetwork, sendRotate, sendCapture, sendCopy, sendCommand, finish, connect, disconnect, drawStill }
}

/** 设备窗口命令按钮配置（全局共享一次请求，表达式不下发到前端） */
export interface DeviceCommandButton { id: string; label: string; description?: string }
export function useDeviceCommands() {
  return useState<DeviceCommandButton[]>('device-commands', () => [])
}

/** 拉取命令按钮配置（幂等：已加载则跳过，强制刷新传 force） */
export async function loadDeviceCommands(force = false) {
  const state = useDeviceCommands()
  if (state.value.length && !force) return state.value
  try {
    const res = await $fetch<{ commands: DeviceCommandButton[] }>('/api/device-commands')
    state.value = res?.commands || []
  } catch {
    state.value = []
  }
  return state.value
}

/**
 * 一键结束一次运行里的所有窗口。
 * 与单设备 finish 走同一条 HTTP 兜底通道，后端逐个给仍在运行的 deviceIdx 发信号。
 */
export async function finishAllRun(runId: string): Promise<number> {
  const res = await $fetch<{ count: number }>(`/api/runs/${runId}/finish-all`, { method: 'POST' })
  return res.count
}
