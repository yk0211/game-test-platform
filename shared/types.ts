/**
 * 前后端共享类型定义。
 * Nuxt 4 自动将 shared/ 目录纳入别名 #shared。
 */

export type GameEngine = 'cocos2' | 'cocos3' | 'other'
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted'
export type DeviceStatus = 'pending' | 'running' | 'ok' | 'failed'

/** 用户角色：admin 可管理成员；游戏/用例按账号归属，各自只能管理自己的配置 */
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

/** 游戏配置（按账号归属；旧数据首次读取时补为 admin 的 ownerId） */
export interface Game {
  id: string
  ownerId?: string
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

/** 设备画像（按账号归属；每个账号拥有自己的一套设备预设） */
export interface DeviceProfile {
  id: string
  ownerId?: string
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
  ownerId?: string
  gameId: string
  name: string
  yaml: string
  createdAt: number
}

/** 批量变量：一次运行里每个实例一组，供 DSL 的 ${name} 占位符替换 */
export type RunVariables = Record<string, string | number | boolean | null>

/** 业务动作的参数声明：仅用于校验与前端提示 */
export interface BusinessActionParam {
  name: string
  label?: string
  required?: boolean
  default?: string | number | boolean
}

/**
 * 通用业务动作：外置 YAML，全局共享（data/business-actions/*.yaml）。
 * 平台不认识具体业务，只负责在页面上下文执行 script 并记录统一回执。
 */
export interface BusinessAction {
  id: string
  label: string
  description?: string
  params?: BusinessActionParam[]
  /** 在哪个 frame 执行：URL 子串；留空=主 frame 优先，未命中则遍历全部 */
  frame?: string
  /** JS 函数体，形参 args；可 await，须 return { ok, data?, error? } */
  script: string
  timeoutMs?: number
  retries?: number
  /** 提交类动作成功后可能触发页面跳转；声明后导航销毁上下文视为成功 */
  successOnNavigation?: boolean
}

/** 前端可见的业务动作元数据：绝不包含 script，避免暴露执行入口 */
export type BusinessActionView = Pick<
  BusinessAction,
  'id' | 'label' | 'description' | 'params' | 'frame'
>

/** 单个业务动作的执行结果 */
export interface ActionResult {
  id: string
  ok: boolean
  data?: unknown
  error?: string
  ms: number
  attempt: number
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
  /** 实时推帧 DPR：设备模拟仍是 deviceScaleFactor，仅实时帧按此降采样 */
  liveDpr?: number
  /** 浏览器内实测视口（innerWidth/innerHeight/devicePixelRatio），用于校验设备模拟是否真的生效 */
  actualViewport?: { width: number; height: number; dpr: number }
  /** 当前是否为横屏；由服务端 CDP 旋转后持久化，设备墙据此渲染 */
  landscape?: boolean
  videoKey?: string
  /** 完整 console 日志产物 key（JSONL，落盘 RustFS）；无人观看期间不采集，故可能不存在 */
  consoleLogKey?: string
  screenshots: string[]
  events: RunEvent[]
  /** 本次实例分到的批量变量（敏感值仅存服务端运行记录） */
  variables?: RunVariables
  /** DSL action 步骤的执行结果 */
  actionResults?: ActionResult[]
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

/** 实例配额：单用户单次 6 个、累计活跃 6 个；全局活跃 18 个（3 Chrome × 6 Context） */
export const MAX_INSTANCES_PER_RUN = 6
export const MAX_ACTIVE_INSTANCES_PER_USER = 6
export const MAX_TOTAL_ACTIVE_INSTANCES = 18

/** 创建运行请求体 */
export interface CreateRunInput {
  gameId: string
  caseId: string
  deviceIds: string[]
  /** 每个设备画像开几个独立窗口，默认 1，范围 1–6；单次总实例数不超过 6 */
  instances?: number
  /** 批量变量：与展开后的实例一一对应，元素个数必须等于 deviceIds.length × instances */
  variables?: RunVariables[]
}

/** WebSocket 客户端 → 服务端消息 */
export type WsClientMessage =
  | { type: 'subscribe'; runId: string; deviceIdx: number }
  | { type: 'unsubscribe'; runId: string; deviceIdx: number }
  | {
      type: 'takeover'
      runId: string
      deviceIdx: number
      action: 'tap' | 'key' | 'keyDown' | 'keyUp' | 'keySync' | 'insertText' | 'copy'
        | 'swipe' | 'rotate' | 'network' | 'capture' | 'dragStart' | 'dragMove' | 'dragEnd'
      x?: number; y?: number; key?: string
      /** 拖拽触点标识：同一手势的 start/move/end 必须一致，支持多指 */
      pointerId?: number
      /** 键盘修饰键状态：服务端据此同步 Shift/Ctrl/Alt/Meta，保证组合键正确 */
      modifiers?: { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }
      /** 键盘自动重复（长按） */
      repeat?: boolean
      /** IME 组合输入的最终文本 */
      text?: string
      /** swipe 起点/终点（CSS 视口坐标） */
      fromX?: number; fromY?: number; toX?: number; toY?: number
      /** rotate：是否横屏（交换设备预设视口的宽高） */
      landscape?: boolean
      /** network：网络模式，normal 恢复预设、weak 弱网、offline 断网 */
      mode?: 'normal' | 'weak' | 'offline'
      /** 网络切换 / 旋转请求 ID，用于匹配服务端执行回执 */
      requestId?: string
    }
  /** 仅订阅 console 日志（不占画面观看名额、不触发实时帧流） */
  | { type: 'subscribe_logs'; runId: string; deviceIdx: number }
  | { type: 'unsubscribe_logs'; runId: string; deviceIdx: number }
  /**
   * 执行设备窗口下方配置的命令按钮（JS 表达式只存在于服务端配置，客户端只传 id）。
   * requestId 用于匹配 command_result 回执。
   */
  | { type: 'run_command'; runId: string; deviceIdx: number; commandId: string; requestId: string }
  /** 用户手动结束某台设备的测试（配合 DSL manual 步骤，时间由用户掌控） */
  | { type: 'finish'; runId: string; deviceIdx: number }

/**
 * 当前帧图像在设备视口里的真实矩形（CSS 像素，主 frame 坐标系）。
 * 页内 canvas 源只包含游戏 iframe 那块 canvas（如 440×841），不是整屏；
 * 前端据此把帧画到正确位置，并把点击按视口坐标换算回设备，避免整屏拉伸导致点位偏移。
 * vw/vh 是测量时主 frame 的 innerWidth/innerHeight（旋转/缩放后按此归一化）。
 */
export interface FrameGeom {
  x: number
  y: number
  w: number
  h: number
  vw: number
  vh: number
}

/** WebSocket 服务端 → 客户端消息（控制类；帧为二进制直发） */
export type WsServerMessage =
  | { type: 'frame_geom'; runId: string; deviceIdx: number; geom: FrameGeom }
  /**
   * 底图帧：整屏 JPEG（base64）。canvas 实时帧只含游戏 iframe 那块画布，
   * 顶部导航/弹窗等主页面 DOM 不在其中；前端把底图铺满整屏后再把 canvas 帧叠上去。
   */
  | { type: 'frame_base'; runId: string; deviceIdx: number; data: string; at: number }
  | { type: 'event'; runId: string; deviceIdx: number; event: RunEvent }
  | { type: 'status'; runId: string; deviceIdx: number; status: DeviceStatus }
  | { type: 'rotation'; runId: string; deviceIdx: number; landscape: boolean }
  | { type: 'takeover_result'; runId: string; deviceIdx: number; requestId: string; ok: boolean; error?: string; /** capture 成功时返回落盘的产物 key */ key?: string; /** copy 成功时返回设备内选中的文本 */ text?: string }
  /** 命令按钮执行回执：text 为 JS 表达式求值结果的 JSON 字符串（console.log 的输出走 event 通道） */
  | { type: 'command_result'; runId: string; deviceIdx: number; requestId: string; ok: boolean; error?: string; text?: string; /** 失败诊断详情（如当前 frame URL 列表），不在工具栏直接铺开 */ details?: string[] }
  | { type: 'subscribed'; runId: string; deviceIdx: number }
  /** 定时采样的网络延迟（Resource Timing 中位数或连接 RTT 估算） */
  | { type: 'net_latency'; runId: string; deviceIdx: number; ms: number | null; source: 'resource' | 'rtt' | 'none'; at: number }
  /** 订阅日志时先补发环形缓冲里的历史 console，再收实时 event */
  | { type: 'console_history'; runId: string; deviceIdx: number; events: RunEvent[]; complete: boolean; /** 运行结束后环形缓冲已清空，完整日志从这个产物 key 拉取 */ logKey?: string }
