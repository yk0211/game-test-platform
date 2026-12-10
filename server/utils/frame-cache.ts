import { bus, frameTopic } from './bus'

/**
 * 每路设备的最近一帧图像缓存（JPEG 实时帧 / WebP 静态截图）。
 * captureScreenshot 是主动抓帧、服务端原本不重放，导致「运行结束后打开详情页」
 * 或「容器重建后」订阅者收不到任何帧、设备墙黑屏。
 * 这里在广播帧时顺手存一份，新订阅时立即回放末帧。
 */
const lastFrames = new Map<string, Buffer>()
/** 上一帧的轻量指纹，用于画面静止时跳过重复广播（增量推流） */
const lastHashes = new Map<string, number>()
const MAX_ENTRIES = 300 // 上限保护：约 300 路末帧，超出淘汰最早的

/**
 * 帧指纹：对图像字节均匀采样做 FNV-1a。
 * 全量 hash 一张 3x JPEG（约 300KB）在 10 路 × 8fps 下要扫 30MB/s，没必要；
 * 采样约 512 点已足够区分「画面变了」与「画面没变」，且把长度混进去避免采样碰撞。
 */
export function frameHash(buf: Buffer): number {
  let h = 0x811c9dc5
  const step = Math.max(1, Math.floor(buf.length / 512))
  for (let i = 0; i < buf.length; i += step) {
    h ^= buf[i]!
    h = Math.imul(h, 0x01000193)
  }
  h ^= buf.length
  h = Math.imul(h, 0x01000193)
  return h >>> 0
}

/**
 * 广播一帧并缓存为末帧（替代直接 bus.emit(frameTopic)）。
 *
 * @param dedupe 为 true 时启用帧指纹去重：画面静止（字节不变）则跳过广播，
 *               前端不会收到帧、canvas 不会重绘 —— 这就是"增量更新"在帧流上的落地：
 *               静止区域传输量与计算量趋近于零，同时消除重复重绘带来的视觉抖动。
 *               注意末帧缓存始终更新，新订阅者仍能立刻拿到当前画面。
 * @returns 是否真的广播了（去重跳过时返回 false，便于调用方统计有效帧数）
 */
export function broadcastFrame(runId: string, deviceIdx: number, frame: Buffer, dedupe = false): boolean {
  const topic = frameTopic(runId, deviceIdx)
  lastFrames.set(topic, frame)
  if (lastFrames.size > MAX_ENTRIES) {
    const oldest = lastFrames.keys().next().value
    if (oldest !== undefined) {
      lastFrames.delete(oldest)
      lastHashes.delete(oldest)
    }
  }
  if (dedupe) {
    const hash = frameHash(frame)
    if (lastHashes.get(topic) === hash) return false
    lastHashes.set(topic, hash)
  }
  bus.emit(topic, frame)
  return true
}

/** 取某路末帧；无缓存返回 undefined */
export function getLastFrame(runId: string, deviceIdx: number): Buffer | undefined {
  return lastFrames.get(frameTopic(runId, deviceIdx))
}

/** 清除某路的末帧与指纹缓存（运行结束/重试时调用，避免旧画面的指纹影响新一轮） */
export function clearFrameCache(runId: string, deviceIdx: number): void {
  const topic = frameTopic(runId, deviceIdx)
  lastFrames.delete(topic)
  lastHashes.delete(topic)
}
