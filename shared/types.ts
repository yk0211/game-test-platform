/**
 * 前后端共享类型定义。
 * Nuxt 4 自动将 shared/ 目录纳入别名 #shared。
 */

export type GameEngine = 'cocos2' | 'cocos3' | 'other'
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted'
export type DeviceStatus = 'pending' | 'running' | 'ok' | 'failed'

/** 用户角色：admin 可管理成员与公共配置，member 只读配置、只跑自己的用例 */
export type UserRole = 'admin' | 'member'

/** 账号（落盘 data/users.json） */
export interface User {
  id: string
  username: string
  /** scrypt 哈希，格式 `salt:hash`（hex） */
  passwordHash: string
  role: UserRole
  createdAt: number
}

/** 对外暴露的账号信息（无密码哈希） */
export interface UserPublic {
  id: string
  username: string
  role: UserRole
  createdAt: number
}

/** 游戏配置 */
export interface Game {
  id: string
  name: string
  url: string
  engine: GameEngine
  readyCondition?: string
  createdAt: number
}

/** Playwright newContext 设备描述符 */
export interface DeviceDescriptor {
  viewport: { width: number; height: number }
  deviceScaleFactor: number
  isMobile: boolean
  hasTouch: boolean
  userAgent?: string
}

/** CDP 网络节流参数 */
export interface NetworkPreset {
  offline: boolean
  downloadThroughput: number
  uploadThroughput: number
  latency: number
}

/** 设备类别（用于预设库分类展示） */
export type DeviceCategory = 'phone' | 'pad'

/** 设备画像 */
export interface DeviceProfile {
  id: string
  name: string
  descriptor: DeviceDescriptor
  network: NetworkPreset
  cpuThrottle: number
  /** 可选：设备分类，仅用于 UI 展示；自定义设备可不带 */
  category?: DeviceCategory
}

/** 测试用例（脚本 DSL 为 YAML 字符串） */
export interface TestCase {
  id: string
  gameId: string
  name: string
  yaml: string
  createdAt: number
}

/** 运行事件（console / pageerror / 网络失败 / 步骤） */
export interface RunEvent {
  ts: number
  level: 'info' | 'warn' | 'error'
  type: string
  text: string
}

/** 单设备运行结果 */
export interface DeviceRun {
  name: string
  status: DeviceStatus
  /** 运行时锁定的设备画像快照：真实视口 / DPR / 分类，供运行详情按真实尺寸展示 */
  deviceId?: string
  /** 多开：来源设备画像 ID，以及该画像的第几个窗口（0-based） */
  sourceDeviceId?: string
  instanceIndex?: number
  category?: DeviceCategory
  viewport?: { width: number; height: number }
  deviceScaleFactor?: number
  /** 浏览器内实测视口（innerWidth/innerHeight/devicePixelRatio），用于校验设备模拟是否真的生效 */
  actualViewport?: { width: number; height: number; dpr: number }
  fpsP5?: number
  videoKey?: string
  screenshots: string[]
  events: RunEvent[]
  error?: string
  startedAt?: number
  finishedAt?: number
}

/** 一次运行（落盘到 data/runs/<id>.json） */
export interface RunRecord {
  id: string
  /** 归属用户 ID：运行记录按 data/runs/<ownerId>/ 分目录 */
  ownerId: string
  gameId: string
  caseId: string
  deviceIds: string[]
  /** 每个设备画像展开的窗口数；devices 长度 = deviceIds.length × instances */
  instances?: number
  status: RunStatus
  createdAt: number
  startedAt?: number
  finishedAt?: number
  devices: DeviceRun[]
  error?: string
}

/** 创建运行请求体 */
export interface CreateRunInput {
  gameId: string
  caseId: string
  deviceIds: string[]
  /** 每个设备画像开几个独立窗口，默认 4，范围 1–10；总窗口数不超过 10 */
  instances?: number
}

/** WebSocket 客户端 → 服务端消息 */
export type WsClientMessage =
  | { type: 'subscribe'; runId: string; deviceIdx: number }
  | { type: 'unsubscribe'; runId: string; deviceIdx: number }
  | {
      type: 'takeover'
      runId: string
      deviceIdx: number
      action: 'tap' | 'key' | 'swipe'
      x?: number; y?: number; key?: string
      /** swipe 起点/终点（CSS 视口坐标） */
      fromX?: number; fromY?: number; toX?: number; toY?: number
    }
  /** 用户手动结束某台设备的测试（配合 DSL manual 步骤，时间由用户掌控） */
  | { type: 'finish'; runId: string; deviceIdx: number }

/** WebSocket 服务端 → 客户端消息（控制类；帧为二进制直发） */
export type WsServerMessage =
  | { type: 'event'; runId: string; deviceIdx: number; event: RunEvent }
  | { type: 'status'; runId: string; deviceIdx: number; status: DeviceStatus }
  | { type: 'subscribed'; runId: string; deviceIdx: number }
