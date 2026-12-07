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
  }

  /** 切换设备时清空上一路的日志，避免两路混在一起 */
  function reset() {
    events.value = []
    complete.value = false
  }

  onMounted(connect)
  onUnmounted(disconnect)
  watch([runId, deviceIdx], () => { reset(); connect() })

  return { events, connected, complete, reset, connect, disconnect }
}
