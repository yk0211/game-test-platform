import type { RunEvent, DeviceStatus } from '#shared/types'

/**
 * 订阅单设备实时流：WebSocket 二进制帧（JPEG）→ ImageBitmap → canvas，
 * 同时接收事件 / 状态 JSON。发送接管指令用 sendTakeover。
 */
export function useLiveStream(runId: Ref<string>, deviceIdx: Ref<number>) {
  const canvas = ref<HTMLCanvasElement | null>(null)
  const events = ref<RunEvent[]>([])
  const status = ref<DeviceStatus>('pending')
  const connected = ref(false)
  let ws: WebSocket | null = null
  let url: string | null = null
  interface TakeoverResult { key?: string; text?: string }
  const pendingTakeovers = new Map<string, {
    resolve: (result: TakeoverResult) => void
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

  /** 把位图画到 canvas（实时帧与静态兜底图共用） */
  function paint(bmp: ImageBitmap) {
    const el = canvas.value
    if (!el) { bmp.close(); return }
    const ctx = el.getContext('2d')
    if (!ctx) { bmp.close(); return }
    if (el.width !== bmp.width || el.height !== bmp.height) {
      el.width = bmp.width
      el.height = bmp.height
    }
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
  }

  function drawFrame(blob: Blob) {
    createImageBitmap(blob).then(paint).catch(() => {})
  }

  /**
   * 静态兜底：用已落盘的截图 URL 画一帧底图。
   * 服务端末帧缓存丢失（如容器重建）或运行结束后首次打开时，
   * 保证设备墙不是纯黑，而是显示用例截图。
   */
  function drawStill(url: string) {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      createImageBitmap(img).then(paint).catch(() => {})
    }
    img.src = url
  }

  function connect() {
    if (!runId.value) return
    disconnect()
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
          if (msg.type === 'takeover_result') settleTakeover(msg.requestId, msg.ok ? undefined : (msg.error || '操作失败'), msg.key, msg.text)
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
    for (const requestId of [...pendingTakeovers.keys()]) settleTakeover(requestId, '连接已断开')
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

  return { canvas, events, status, connected, sendTakeover, sendNetwork, sendRotate, sendCapture, sendCopy, finish, connect, disconnect, drawStill }
}

/**
 * 一键结束一次运行里的所有窗口。
 * 与单设备 finish 走同一条 HTTP 兜底通道，后端逐个给仍在运行的 deviceIdx 发信号。
 */
export async function finishAllRun(runId: string): Promise<number> {
  const res = await $fetch<{ count: number }>(`/api/runs/${runId}/finish-all`, { method: 'POST' })
  return res.count
}
