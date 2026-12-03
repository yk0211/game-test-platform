import { bus, frameTopic } from './bus'

/**
 * 每路设备的最近一帧 JPEG 缓存。
 * screencast 是纯实时流、服务端原本不重放，导致「运行结束后打开详情页」
 * 或「容器重建后」订阅者收不到任何帧、设备墙黑屏。
 * 这里在广播帧时顺手存一份，新订阅时立即回放末帧。
 */
const lastFrames = new Map<string, Buffer>()
const MAX_ENTRIES = 300 // 上限保护：约 300 路末帧，超出淘汰最早的

/** 广播一帧并缓存为末帧（替代直接 bus.emit(frameTopic)） */
export function broadcastFrame(runId: string, deviceIdx: number, frame: Buffer): void {
  const topic = frameTopic(runId, deviceIdx)
  lastFrames.set(topic, frame)
  if (lastFrames.size > MAX_ENTRIES) {
    const oldest = lastFrames.keys().next().value
    if (oldest !== undefined) lastFrames.delete(oldest)
  }
  bus.emit(topic, frame)
}

/** 取某路末帧；无缓存返回 undefined */
export function getLastFrame(runId: string, deviceIdx: number): Buffer | undefined {
  return lastFrames.get(frameTopic(runId, deviceIdx))
}
