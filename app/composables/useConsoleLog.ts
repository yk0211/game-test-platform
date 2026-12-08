import type { RunEvent } from '#shared/types'

/** 同一毫秒可能有多条日志，去重键用 时间戳+类型+内容 */
const keyOf = (e: RunEvent) => `${e.ts}|${e.type}|${e.text}`

/**
 * 单设备 console 日志订阅：只发 subscribe_logs，不订阅画面帧、不占画面观看名额。
 * 连上先收 console_history 补最近 500 条，随后收实时 event（仅 console 类）。
 * 运行结束后环形缓冲已被 takeConsoleAll 清空，此时从报告的 consoleLogKey 读完整 JSONL。
 */
export function useConsoleLog(runId: Ref<string>, deviceIdx: Ref<number>) {
  const events = ref<RunEvent[]>([])
  const connected = ref(false)
  const complete = ref(false)
  let ws: WebSocket | null = null

  /** 配置命令回执等待表（与画面通道无关，复用日志页这条 WS） */
  interface CommandResult { text?: string }
  const pendingCommands = new Map<string, {
    resolve: (r: CommandResult) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()

  function settleCommand(requestId: string, error?: string, text?: string, details?: string[]) {
    const pending = pendingCommands.get(requestId)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingCommands.delete(requestId)
    if (error) {
      const err = new Error(error) as Error & { details?: string[] }
      if (details?.length) err.details = details
      pending.reject(err)
    } else pending.resolve({ text })
  }

  /**
   * 执行服务端白名单命令（如 enable-cocos-debug）。
   * 表达式不下发，前端只传 commandId；运行结束后 CDP 会话关闭，会明确失败。
   */
  function sendCommand(commandId: string, timeoutMs = 8000): Promise<CommandResult> {
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('日志连接未建立'))
    const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
    return new Promise<CommandResult>((resolve, reject) => {
      const timer = setTimeout(() => settleCommand(requestId, '命令执行超时'), timeoutMs)
      pendingCommands.set(requestId, { resolve, reject, timer })
      ws!.send(JSON.stringify({
        type: 'run_command', runId: runId.value, deviceIdx: deviceIdx.value, commandId, requestId,
      }))
    })
  }

  /** 从 RustFS 拉完整 JSONL（运行结束后才有），避免只显示最近 500 条 */
  async function loadFullLog(key: string) {
    try {
      const text = await $fetch<string>(`/api/artifacts/${key}`, { responseType: 'text' })
      const parsed = text.split('\n').filter(Boolean).map(line => {
        try { return JSON.parse(line) as RunEvent } catch { return null }
      }).filter((e): e is RunEvent => !!e)
      if (parsed.length) events.value = parsed.sort((a, b) => a.ts - b.ts)
    } catch { /* 产物不可用则保留环形缓冲历史 */ }
  }

  function connect() {
    disconnect()
    if (!runId.value) return
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    ws = new WebSocket(`${proto}//${location.host}/_ws/stream`)
    ws.onopen = () => {
      connected.value = true
      ws?.send(JSON.stringify({ type: 'subscribe_logs', runId: runId.value, deviceIdx: deviceIdx.value }))
    }
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return
      try {
        const msg = JSON.parse(ev.data)
        if (msg.type === 'command_result') {
          settleCommand(msg.requestId, msg.ok ? undefined : (msg.error || '命令执行失败'), msg.text, msg.details)
          return
        }
        if (msg.type === 'console_history') {
          // 历史与可能先到的实时 event 合并去重后按时间升序；同毫秒多条日志用内容区分
          const merged = new Map<string, RunEvent>()
          for (const e of (msg.events || []) as RunEvent[]) merged.set(keyOf(e), e)
          for (const e of events.value) merged.set(keyOf(e), e)
          events.value = [...merged.values()].sort((a, b) => a.ts - b.ts)
          complete.value = !!msg.complete
          // 运行结束后环形缓冲被清空，完整日志在 RustFS：直接拉 JSONL 覆盖
          if (msg.logKey) void loadFullLog(msg.logKey)
        } else if (msg.type === 'event' && msg.deviceIdx === deviceIdx.value && msg.event?.type === 'console') {
          const e = msg.event as RunEvent
          if (!events.value.some(x => keyOf(x) === keyOf(e))) events.value.push(e)
        }
      } catch { /* 忽略非 JSON 消息 */ }
    }
    ws.onclose = () => { connected.value = false }
    ws.onerror = () => { connected.value = false }
  }

  function disconnect() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try { ws.send(JSON.stringify({ type: 'unsubscribe_logs', runId: runId.value, deviceIdx: deviceIdx.value })) } catch { /* noop */ }
      ws.close()
    }
    ws = null
    connected.value = false
    for (const requestId of [...pendingCommands.keys()]) settleCommand(requestId, '连接已断开')
  }

  /** 切换设备时清空上一路的日志，避免两路混在一起 */
  function reset() {
    events.value = []
    complete.value = false
  }

  onMounted(connect)
  onUnmounted(disconnect)
  watch([runId, deviceIdx], () => { reset(); connect() })

  return { events, connected, complete, reset, connect, disconnect, sendCommand }
}
