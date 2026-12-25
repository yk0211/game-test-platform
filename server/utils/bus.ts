import { EventEmitter } from 'node:events'
import type { RunEvent, DeviceStatus, WsClientMessage, FrameGeom } from '#shared/types'

/**
 * 进程内事件总线。既然 Runner 与 WS Hub 在同一进程，
 * 事件的 emit 就是一次函数调用，无需 Redis pub/sub 序列化往返。
 */
/**
 * 挂到 globalThis：Nitro 可能把同一份 utils 分别打进 runner / WS / API 多个 chunk，
 * 各自 new 一个 EventEmitter 会导致"这边 emit、那边没监听"。全局单例确保跨 chunk 共享。
 */
const g = globalThis as typeof globalThis & { __gameTestBus?: EventEmitter }
if (!g.__gameTestBus) {
  g.__gameTestBus = new EventEmitter()
  // 10 路设备 × 多路订阅者可能超过默认 10 个监听器上限
  g.__gameTestBus.setMaxListeners(0)
}
export const bus = g.__gameTestBus

/** 帧通道命名：frame:<runId>:<deviceIdx>，载荷为 JPEG Buffer */
export const frameTopic = (runId: string, deviceIdx: number) => `frame:${runId}:${deviceIdx}`
/** 事件通道命名：event:<runId> */
export const eventTopic = (runId: string) => `event:${runId}`
/** 状态通道命名：status:<runId> */
export const statusTopic = (runId: string) => `status:${runId}`
/** 旋转状态通道：rotation:<runId>:<deviceIdx> */
export const rotationTopic = (runId: string, deviceIdx: number) => `rotation:${runId}:${deviceIdx}`
/** 接管指令通道：takeover:<runId>:<deviceIdx> */
export const takeoverTopic = (runId: string, deviceIdx: number) => `takeover:${runId}:${deviceIdx}`
/** 接管执行回执通道：takeover-result:<runId>:<deviceIdx> */
export const takeoverResultTopic = (runId: string, deviceIdx: number) => `takeover-result:${runId}:${deviceIdx}`
/** 配置命令按钮通道：command:<runId>:<deviceIdx> */
export const commandTopic = (runId: string, deviceIdx: number) => `command:${runId}:${deviceIdx}`
/** 配置命令执行回执通道：command-result:<runId>:<deviceIdx> */
export const commandResultTopic = (runId: string, deviceIdx: number) => `command-result:${runId}:${deviceIdx}`
/** 用户手动结束信号通道：finish:<runId>:<deviceIdx>（DSL manual 步骤等待它） */
export const finishTopic = (runId: string, deviceIdx: number) => `finish:${runId}:${deviceIdx}`
/** 观看者数量变化通道：viewers:<runId>:<deviceIdx>（runner 据此切换帧策略） */
export const viewerTopic = (runId: string, deviceIdx: number) => `viewers:${runId}:${deviceIdx}`
/** console 日志查看者数量变化通道：console-viewers:<runId>:<deviceIdx>（runner 据此决定采集日志） */
export const consoleViewerTopic = (runId: string, deviceIdx: number) => `console-viewers:${runId}:${deviceIdx}`
/** 网络延迟采样通道：net-latency:<runId>:<deviceIdx>（定时采样，不写 RunRecord） */
export const netLatencyTopic = (runId: string, deviceIdx: number) => `net-latency:${runId}:${deviceIdx}`
/** 帧几何通道：frame-geom:<runId>:<deviceIdx>（当前帧在视口里的真实矩形，变化时才广播） */
export const frameGeomTopic = (runId: string, deviceIdx: number) => `frame-geom:${runId}:${deviceIdx}`
/** 底图帧通道：frame-base:<runId>:<deviceIdx>（整屏 JPEG base64，canvas 实时帧下方的 DOM 底图） */
export const frameBaseTopic = (runId: string, deviceIdx: number) => `frame-base:${runId}:${deviceIdx}`

/** 各 topic 的 payload interface：emit 与 on 两侧共享同一份形状，不再靠注释约定 */
export interface TopicPayloadMap {
  event: { runId: string; deviceIdx: number; event: RunEvent }
  status: { runId: string; deviceIdx: number; status: DeviceStatus }
  rotation: { runId: string; deviceIdx: number; landscape: boolean }
  takeover: WsClientMessage
  takeoverResult: { requestId: string; ok: boolean; key?: string; text?: string; error?: string }
  command: WsClientMessage
  commandResult: { requestId: string; ok: boolean; text?: string; error?: string; details?: string[] }
  viewer: { runId: string; deviceIdx: number; count: number }
  frameGeom: { runId: string; deviceIdx: number; geom: FrameGeom }
  frameBase: { runId: string; deviceIdx: number; data: string; at: number }
  finish: void
}

export interface NetLatencySample {
  /** 中位数 RTT（ms）；无可用样本为 null */
  ms: number | null
  /** resource=真实请求耗时；rtt=浏览器连接估算；none=暂无样本 */
  source: 'resource' | 'rtt' | 'none'
  at: number
}

/**
 * 每路最近一次网络延迟。与 viewer 计数同样挂 globalThis，确保 runner / WS 不同 chunk 共享。
 * 只做短时回放，不落盘、不写 RunRecord，避免定时采样污染报告与磁盘。
 */
export interface NetLatencyPayload extends NetLatencySample {
  runId: string
  deviceIdx: number
}

const ng = globalThis as typeof globalThis & { __gameTestNetLatency?: Map<string, NetLatencyPayload> }
if (!ng.__gameTestNetLatency) ng.__gameTestNetLatency = new Map()
const netLatencies = ng.__gameTestNetLatency
const netLatencyKey = (runId: string, deviceIdx: number) => `${runId}:${deviceIdx}`

export function setNetLatency(runId: string, deviceIdx: number, ms: number | null, source: NetLatencySample['source']): NetLatencyPayload {
  const payload: NetLatencyPayload = { runId, deviceIdx, ms, source, at: Date.now() }
  netLatencies.set(netLatencyKey(runId, deviceIdx), payload)
  bus.emit(netLatencyTopic(runId, deviceIdx), payload)
  return payload
}

export function getNetLatency(runId: string, deviceIdx: number): NetLatencyPayload | undefined {
  const payload = netLatencies.get(netLatencyKey(runId, deviceIdx))
  if (payload && Date.now() - payload.at > 30_000) return undefined
  return payload
}

export function clearNetLatency(runId: string, deviceIdx?: number): void {
  if (deviceIdx !== undefined) netLatencies.delete(netLatencyKey(runId, deviceIdx))
  else {
    for (const key of netLatencies.keys()) {
      if (key.startsWith(`${runId}:`)) netLatencies.delete(key)
    }
  }
}

/**
 * 每路设备的 WS 订阅者计数。与 bus 同样挂 globalThis，
 * 确保 WS 路由 chunk 与 runner chunk 读写同一份，不会因为打包分片各算各的。
 */
const vg = globalThis as typeof globalThis & { __gameTestViewers?: Map<string, number> }
if (!vg.__gameTestViewers) vg.__gameTestViewers = new Map()
const viewerCounts = vg.__gameTestViewers
const viewerKey = (runId: string, deviceIdx: number) => `${runId}:${deviceIdx}`

/** 当前观看者数量（0 表示无人查看该路设备） */
export function viewerCount(runId: string, deviceIdx: number): number {
  return viewerCounts.get(viewerKey(runId, deviceIdx)) ?? 0
}

/** 增加订阅者并广播新数量，返回变化后的计数 */
export function addViewer(runId: string, deviceIdx: number): number {
  const key = viewerKey(runId, deviceIdx)
  const count = (viewerCounts.get(key) ?? 0) + 1
  viewerCounts.set(key, count)
  bus.emit(viewerTopic(runId, deviceIdx), { runId, deviceIdx, count })
  return count
}

/** 减少订阅者并广播新数量，返回变化后的计数（不会小于 0） */
export function removeViewer(runId: string, deviceIdx: number): number {
  const key = viewerKey(runId, deviceIdx)
  const previous = viewerCounts.get(key) ?? 0
  if (previous === 0) return 0 // 重复退订不广播，避免重置 runner 的空闲计时
  const count = previous - 1
  if (count === 0) viewerCounts.delete(key)
  else viewerCounts.set(key, count)
  bus.emit(viewerTopic(runId, deviceIdx), { runId, deviceIdx, count })
  return count
}

/** 设备运行结束时清理残留计数，防止 peer 未正常 close 造成长期泄漏 */
export function clearViewers(runId: string, deviceIdx: number): void {
  viewerCounts.delete(viewerKey(runId, deviceIdx))
}

/**
 * typed 事件通道：把 topic 字符串与 payload 类型绑在一起。
 * 调用方不再手写 payload 形状、不再用 `handler as any` 绕过 EventEmitter 的宽签名。
 */
export function emitTopic<K extends keyof TopicPayloadMap>(topic: string, payload: TopicPayloadMap[K]): void {
  bus.emit(topic, payload)
}

export function onTopic<K extends keyof TopicPayloadMap>(topic: string, handler: (payload: TopicPayloadMap[K]) => void): void {
  bus.on(topic, handler)
}

export function offTopic<K extends keyof TopicPayloadMap>(topic: string, handler: (payload: TopicPayloadMap[K]) => void): void {
  bus.off(topic, handler)
}

/** console 日志查看者计数：与画面观看者分开，日志页不必开实时帧流也能触发日志采集 */
const cg = globalThis as typeof globalThis & { __gameTestConsoleViewers?: Map<string, number> }
if (!cg.__gameTestConsoleViewers) cg.__gameTestConsoleViewers = new Map()
const consoleViewerCounts = cg.__gameTestConsoleViewers

/** 当前日志查看者数量（0 表示该路无人查看日志） */
export function consoleViewerCount(runId: string, deviceIdx: number): number {
  return consoleViewerCounts.get(viewerKey(runId, deviceIdx)) ?? 0
}

/** 增加日志查看者并广播 */
export function addConsoleViewer(runId: string, deviceIdx: number): number {
  const key = viewerKey(runId, deviceIdx)
  const count = (consoleViewerCounts.get(key) ?? 0) + 1
  consoleViewerCounts.set(key, count)
  bus.emit(consoleViewerTopic(runId, deviceIdx), { runId, deviceIdx, count })
  return count
}

/** 减少日志查看者并广播（不会小于 0） */
export function removeConsoleViewer(runId: string, deviceIdx: number): number {
  const key = viewerKey(runId, deviceIdx)
  const previous = consoleViewerCounts.get(key) ?? 0
  if (previous === 0) return 0
  const count = previous - 1
  if (count === 0) consoleViewerCounts.delete(key)
  else consoleViewerCounts.set(key, count)
  bus.emit(consoleViewerTopic(runId, deviceIdx), { runId, deviceIdx, count })
  return count
}

/** 设备运行结束时清理残留的日志查看者计数 */
export function clearConsoleViewers(runId: string, deviceIdx: number): void {
  consoleViewerCounts.delete(viewerKey(runId, deviceIdx))
}

/**
 * 每路最近一次的帧几何（页内 canvas 源只含游戏 iframe 那块 canvas 时，帧并不是整屏）。
 * 与 netLatency 同样挂 globalThis，保证 runner 与 WS 路由读同一份。
 * 不随运行结束清理：重放末帧（getLastFrame）时仍要按同一几何把图摆回正确位置。
 */
const fg = globalThis as typeof globalThis & { __gameTestFrameGeom?: Map<string, FrameGeom> }
if (!fg.__gameTestFrameGeom) fg.__gameTestFrameGeom = new Map()
const frameGeoms = fg.__gameTestFrameGeom

/** 更新并广播帧几何（仅几何变化时由 runner 调用） */
export function setFrameGeom(runId: string, deviceIdx: number, geom: FrameGeom): void {
  frameGeoms.set(`${runId}:${deviceIdx}`, geom)
  bus.emit(frameGeomTopic(runId, deviceIdx), { runId, deviceIdx, geom })
}

/** 取该路最近一次帧几何；新订阅者回放末帧时一并补发 */
export function getFrameGeom(runId: string, deviceIdx: number): FrameGeom | undefined {
  return frameGeoms.get(`${runId}:${deviceIdx}`)
}
