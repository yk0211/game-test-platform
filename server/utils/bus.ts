import { EventEmitter } from 'node:events'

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
/** 接管指令通道：takeover:<runId>:<deviceIdx> */
export const takeoverTopic = (runId: string, deviceIdx: number) => `takeover:${runId}:${deviceIdx}`
/** 接管执行回执通道：takeover-result:<runId>:<deviceIdx> */
export const takeoverResultTopic = (runId: string, deviceIdx: number) => `takeover-result:${runId}:${deviceIdx}`
/** 用户手动结束信号通道：finish:<runId>:<deviceIdx>（DSL manual 步骤等待它） */
export const finishTopic = (runId: string, deviceIdx: number) => `finish:${runId}:${deviceIdx}`
