import { bus, finishTopic } from './bus'

/**
 * 用户手动结束信号。带"提前到达"缓存：
 * 用户点「结束」可能早于 runner 执行到 manual 步骤，
 * 这里先记一笔，manual 步骤开始时会消费掉缓存，避免丢信号导致永远等待。
 */
/** 同样挂 globalThis，避免 WS chunk 与 runner chunk 各持一份 pending */
const g = globalThis as typeof globalThis & { __finishPending?: Set<string> }
if (!g.__finishPending) g.__finishPending = new Set<string>()
const pending = g.__finishPending
const keyOf = (runId: string, deviceIdx: number) => `${runId}:${deviceIdx}`

/** 发布结束信号（WS 或 HTTP 收到 finish 时调用） */
export function publishFinish(runId: string, deviceIdx: number): void {
  const key = keyOf(runId, deviceIdx)
  pending.add(key)
  console.log(`[finish] publish run=${runId} idx=${deviceIdx} listeners=${bus.listenerCount(finishTopic(runId, deviceIdx))}`)
  bus.emit(finishTopic(runId, deviceIdx))
}

/**
 * 等待结束信号。若之前已到达则立即返回；
 * 否则挂监听，收到信号后 resolve 并清理。
 */
export function waitFinish(runId: string, deviceIdx: number): Promise<void> {
  const key = keyOf(runId, deviceIdx)
  if (pending.has(key)) {
    pending.delete(key)
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const topic = finishTopic(runId, deviceIdx)
    const handler = () => {
      bus.off(topic, handler)
      pending.delete(key)
      resolve()
    }
    bus.on(topic, handler)
  })
}

/**
 * 清空残留信号：不传参数全清；传 runId 清该运行；再传 deviceIdx 只清该窗口。
 * 用例没有 manual 步骤时 publishFinish 的信号无人消费，必须在收尾时主动清理。
 */
export function clearFinishSignals(runId?: string, deviceIdx?: number): void {
  if (runId === undefined) { pending.clear(); return }
  for (const key of [...pending]) {
    if (deviceIdx !== undefined) {
      if (key === keyOf(runId, deviceIdx)) pending.delete(key)
    } else if (key.startsWith(`${runId}:`)) {
      pending.delete(key)
    }
  }
}
