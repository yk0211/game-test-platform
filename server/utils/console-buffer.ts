import type { RunEvent } from '#shared/types'

/**
 * 每路设备的 console 采集缓冲。
 *
 * 两份数据：
 * - recent：环形缓冲，只留最近 MAX_RECENT 条，用于新订阅者连上时补发历史（否则日志页一片空白）
 * - all：本次运行采集到的全部日志，运行结束时落盘 RustFS 完整日志
 *
 * 采集开关由调用方（runner）按 viewerCount 决定：没人观看时不采集，
 * 因此 all 里只有"有人观看期间"的日志，这是省资源的代价。
 *
 * 挂 globalThis：Nitro 可能把 utils 分别打进 runner / WS 多个 chunk，
 * 各自 new Map 会导致 runner 写入、WS 读不到历史。
 */
const MAX_RECENT = 500

interface BufferEntry {
  recent: RunEvent[]
  all: RunEvent[]
}

const g = globalThis as typeof globalThis & { __gameTestConsoleBuffers?: Map<string, BufferEntry> }
if (!g.__gameTestConsoleBuffers) g.__gameTestConsoleBuffers = new Map()
const buffers = g.__gameTestConsoleBuffers

const keyOf = (runId: string, deviceIdx: number) => `${runId}:${deviceIdx}`

function ensure(runId: string, deviceIdx: number): BufferEntry {
  const key = keyOf(runId, deviceIdx)
  let entry = buffers.get(key)
  if (!entry) {
    entry = { recent: [], all: [] }
    buffers.set(key, entry)
  }
  return entry
}

/** 追加一条 console 日志：recent 环形裁剪，all 全量保留 */
export function pushConsole(runId: string, deviceIdx: number, event: RunEvent): void {
  const entry = ensure(runId, deviceIdx)
  entry.recent.push(event)
  if (entry.recent.length > MAX_RECENT) entry.recent.shift()
  entry.all.push(event)
}

/** 取最近 N 条历史，供订阅时补发（返回副本，避免调用方改到缓冲） */
export function getConsoleHistory(runId: string, deviceIdx: number): RunEvent[] {
  return [...ensure(runId, deviceIdx).recent]
}

/** 取全部日志并清除缓冲，供运行结束时落盘；返回空数组表示该路未采到任何日志 */
export function takeConsoleAll(runId: string, deviceIdx: number): RunEvent[] {
  const key = keyOf(runId, deviceIdx)
  const entry = buffers.get(key)
  buffers.delete(key)
  return entry ? entry.all : []
}

/** 清理残留缓冲，防止异常结束时长期占用内存 */
export function clearConsole(runId: string, deviceIdx: number): void {
  buffers.delete(keyOf(runId, deviceIdx))
}

/** JSONL：每行一条 RunEvent，便于按行检索与流式落盘 */
export function toJsonl(events: RunEvent[]): Buffer {
  if (!events.length) return Buffer.alloc(0)
  return Buffer.from(events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8')
}
