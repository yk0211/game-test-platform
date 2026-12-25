import type { WsClientMessage, WsServerMessage, UserPublic } from '#shared/types'
import { publishFinish } from '../../utils/finish-signal'
import { userFromCookieHeader } from '../../utils/auth'
import { getRunForUser, getRunInternal } from '../../utils/store'
import { eventTopic, rotationTopic, takeoverResultTopic, commandTopic, commandResultTopic, addViewer, removeViewer, addConsoleViewer, removeConsoleViewer, netLatencyTopic, getNetLatency, frameGeomTopic, getFrameGeom, frameBaseTopic } from '../../utils/bus'
import type { TopicPayloadMap } from '../../utils/bus'
import { getConsoleHistory } from '../../utils/console-buffer'
import { getLastFrame, getLastFrameBase } from '../../utils/frame-cache'

/** WS 握手时解析出的用户，挂在 peer 上，后续所有消息按它做归属校验 */
function userOf(peer: any): UserPublic | null {
  return peer.__user || null
}

/** 校验该用户是否有权访问这个 run：成员只能碰自己的，admin 全部放行 */
function canAccess(peer: any, runId: string): boolean {
  const user = userOf(peer)
  if (!user) return false
  return !!getRunForUser(runId, user)
}

/** 新订阅或重复订阅时补发当前旋转状态，避免前端本地状态与服务端不一致。 */
function sendRotation(peer: any, runId: string, deviceIdx: number): void {
  const landscape = !!getRunInternal(runId)?.devices[deviceIdx]?.landscape
  peer.send(JSON.stringify({ type: 'rotation', runId, deviceIdx, landscape } as WsServerMessage))
}

/** 补发当前帧几何：canvas 帧可能只覆盖游戏 iframe 区域，前端要靠它摆正画面与点击坐标 */
function sendFrameGeom(peer: any, runId: string, deviceIdx: number): void {
  const geom = getFrameGeom(runId, deviceIdx)
  if (geom) peer.send(JSON.stringify({ type: 'frame_geom', runId, deviceIdx, geom } as WsServerMessage))
}

/**
 * 补发当前底图：canvas 实时帧只含游戏画布，前端用整屏底图垫底显示顶部导航/弹窗等 DOM。
 * 无底图时不发（新会话或纯截图源），前端按原有逻辑绘制。
 */
function sendFrameBase(peer: any, runId: string, deviceIdx: number): void {
  const base = getLastFrameBase(runId, deviceIdx)
  if (base) {
    peer.send(JSON.stringify({ type: 'frame_base', runId, deviceIdx, data: base.data, at: base.at } as WsServerMessage))
  }
}

/**
 * crossws WebSocket：
 * - 帧（JPEG Buffer）由 Runner 通过 EventEmitter 直接 emit，这里转发给订阅的 peer
 * - 事件 / 状态控制消息走 JSON
 * - 客户端 takeover 指令 emit 回总线，由 Runner 转成 touch/key
 *
 * 每个 peer 订阅某个 run 时，同时挂三路监听：帧 + 事件 + 状态；close 时全部解绑。
 */
interface PeerSubs {
  topics: string[]
  handlers: Array<(...args: any[]) => void>
  /** 当前订阅的设备，用于退订 / 断线时精确减少观看者计数 */
  runId?: string
  deviceIdx?: number
  /** 日志订阅单独一组：日志页与设备墙可以是同一 peer 的两路独立订阅 */
  logTopics: string[]
  logHandlers: Array<(...args: any[]) => void>
  logRunId?: string
  logDeviceIdx?: number
}

function subsOf(peer: any): PeerSubs {
  if (!peer.__subs) peer.__subs = { topics: [], handlers: [], logTopics: [], logHandlers: [] } as PeerSubs
  return peer.__subs as PeerSubs
}

/** 清除画面订阅（含观看者计数） */
function clearSubs(peer: any) {
  const s = subsOf(peer)
  s.handlers.forEach((h, i) => {
    const topic = s.topics[i]
    if (topic) bus.off(topic, h)
  })
  // 解绑与减计数放在一起，保证 subscribe / unsubscribe / close 三条路径都不会漏减
  if (s.runId !== undefined && s.deviceIdx !== undefined) {
    removeViewer(s.runId, s.deviceIdx)
    s.runId = undefined
    s.deviceIdx = undefined
  }
  s.topics = []
  s.handlers = []
}

/** 清除日志订阅（含日志查看者计数），与画面订阅互不影响 */
function clearLogSubs(peer: any) {
  const s = subsOf(peer)
  s.logHandlers.forEach((h, i) => {
    const topic = s.logTopics[i]
    if (topic) bus.off(topic, h)
  })
  if (s.logRunId !== undefined && s.logDeviceIdx !== undefined) {
    removeConsoleViewer(s.logRunId, s.logDeviceIdx)
    s.logRunId = undefined
    s.logDeviceIdx = undefined
  }
  s.logTopics = []
  s.logHandlers = []
}

/** 挂日志监听：与 on() 类似但写进 log 组，避免误清画面订阅 */
function onLog(peer: any, topic: string, handler: (...args: any[]) => void) {
  bus.on(topic, handler)
  const s = subsOf(peer)
  s.logTopics.push(topic)
  s.logHandlers.push(handler)
}

function on(peer: any, topic: string, handler: (...args: any[]) => void) {
  bus.on(topic, handler)
  const s = subsOf(peer)
  s.topics.push(topic)
  s.handlers.push(handler)
}

export default defineWebSocketHandler({
  open(peer) {
    // WS upgrade 不走 Nitro 中间件，这里从请求头 Cookie 独立验用户
    const headers = (peer as any).request?.headers || {}
    const cookie = headers.cookie || headers.get?.('cookie')
    const user = userFromCookieHeader(cookie)
    if (!user) {
      peer.send(JSON.stringify({ type: 'error', message: '未登录' }))
      peer.close(1008, 'unauthorized')
      return
    }
    ;(peer as any).__user = user
    peer.send(JSON.stringify({ type: 'hello' }))
  },

  message(peer, raw) {
    let msg: WsClientMessage
    try {
      msg = JSON.parse(raw.toString()) as WsClientMessage
    } catch {
      return
    }

    if (!userOf(peer)) {
      peer.send(JSON.stringify({ type: 'error', message: '未登录' }))
      return
    }

    if (msg.type === 'subscribe') {
      if (!canAccess(peer, msg.runId)) {
        peer.send(JSON.stringify({ type: 'error', message: '无权访问该运行' }))
        return
      }
      const prev = subsOf(peer)
      if (prev.runId === msg.runId && prev.deviceIdx === msg.deviceIdx) {
        // 同一路重复订阅：只重发末帧，避免计数先减后加造成帧策略来回抖动
        // （先补发几何/底图/旋转，前端拿到末帧时坐标系与底图已就位）
        sendRotation(peer, msg.runId, msg.deviceIdx)
        sendFrameGeom(peer, msg.runId, msg.deviceIdx)
        sendFrameBase(peer, msg.runId, msg.deviceIdx)
        const sameLast = getLastFrame(msg.runId, msg.deviceIdx)
        if (sameLast) peer.send(sameLast)
        peer.send(JSON.stringify({ type: 'subscribed', runId: msg.runId, deviceIdx: msg.deviceIdx } as WsServerMessage))
        return
      }
      clearSubs(peer)
      // 1. 帧：二进制直发
      on(peer, frameTopic(msg.runId, msg.deviceIdx), (frame: Buffer) => peer.send(frame))
      // 1b. 回放顺序：帧几何 → 底图 → 末帧。新订阅者（含运行结束后打开、切回 tab）立即拿到
      //     最后一帧；先补发几何和底图，前端拿到首帧时就能按正确矩形与底图合成绘制。
      sendFrameGeom(peer, msg.runId, msg.deviceIdx)
      sendFrameBase(peer, msg.runId, msg.deviceIdx)
      const last = getLastFrame(msg.runId, msg.deviceIdx)
      if (last) peer.send(last)
      // 1c. 网络延迟：定时采样，新订阅者立即拿到最近一次值
      on(peer, netLatencyTopic(msg.runId, msg.deviceIdx), (p: any) => {
        peer.send(JSON.stringify({ type: 'net_latency', ...p } as WsServerMessage))
      })
      const lastNet = getNetLatency(msg.runId, msg.deviceIdx)
      if (lastNet) peer.send(JSON.stringify({ type: 'net_latency', ...lastNet } as WsServerMessage))
      // 1d. 帧几何变化：canvas 源帧只含游戏 iframe 区域时，前端据此把帧摆到视口正确位置
      on(peer, frameGeomTopic(msg.runId, msg.deviceIdx), (payload: TopicPayloadMap['frameGeom']) => {
        peer.send(JSON.stringify({ type: 'frame_geom', runId: msg.runId, deviceIdx: msg.deviceIdx, geom: payload.geom } as WsServerMessage))
      })
      // 1e. 底图更新：主页面 DOM 区域（顶部导航/弹窗/余额等）变化时随整屏截图刷新
      on(peer, frameBaseTopic(msg.runId, msg.deviceIdx), (payload: TopicPayloadMap['frameBase']) => {
        peer.send(JSON.stringify({ type: 'frame_base', runId: msg.runId, deviceIdx: msg.deviceIdx, data: payload.data, at: payload.at } as WsServerMessage))
      })
      // 2. 事件：JSON
      on(peer, eventTopic(msg.runId), (payload: TopicPayloadMap['event']) => {
        if (payload.deviceIdx !== msg.deviceIdx) return
        peer.send(JSON.stringify({ type: 'event', runId: msg.runId, deviceIdx: msg.deviceIdx, event: payload.event } as WsServerMessage))
      })
      // 3. 状态：JSON
      on(peer, statusTopic(msg.runId), (payload: TopicPayloadMap['status']) => {
        peer.send(JSON.stringify({ type: 'status', runId: msg.runId, deviceIdx: msg.deviceIdx, status: payload.status } as WsServerMessage))
      })
      // 3b. 旋转状态：服务端 CDP 旋转成功后广播
      on(peer, rotationTopic(msg.runId, msg.deviceIdx), (payload: TopicPayloadMap['rotation']) => {
        peer.send(JSON.stringify({ type: 'rotation', ...payload } as WsServerMessage))
      })
      // 4. 接管执行回执：网络切换成功后更新 UI，失败时保留原状态
      on(peer, takeoverResultTopic(msg.runId, msg.deviceIdx), (payload: TopicPayloadMap['takeoverResult']) => {
        peer.send(JSON.stringify({
          type: 'takeover_result', runId: msg.runId, deviceIdx: msg.deviceIdx, ...payload,
        } as WsServerMessage))
      })
      // 5. 配置命令执行回执
      on(peer, commandResultTopic(msg.runId, msg.deviceIdx), (payload: TopicPayloadMap['commandResult']) => {
        peer.send(JSON.stringify({
          type: 'command_result', runId: msg.runId, deviceIdx: msg.deviceIdx, ...payload,
        } as WsServerMessage))
      })
      // 订阅建立后才计数：上面的 clearSubs 已减掉旧订阅，这里加新订阅
      addViewer(msg.runId, msg.deviceIdx)
      const s = subsOf(peer)
      s.runId = msg.runId
      s.deviceIdx = msg.deviceIdx
      sendRotation(peer, msg.runId, msg.deviceIdx)
      peer.send(JSON.stringify({ type: 'subscribed', runId: msg.runId, deviceIdx: msg.deviceIdx } as WsServerMessage))
      return
    }

    if (msg.type === 'unsubscribe') {
      clearSubs(peer)
      return
    }

    if (msg.type === 'takeover') {
      if (!canAccess(peer, msg.runId)) return
      bus.emit(takeoverTopic(msg.runId, msg.deviceIdx), msg)
    }

    if (msg.type === 'run_command') {
      if (!canAccess(peer, msg.runId)) return
      bus.emit(commandTopic(msg.runId, msg.deviceIdx), msg)
    }

    if (msg.type === 'finish') {
      if (!canAccess(peer, msg.runId)) return
      publishFinish(msg.runId, msg.deviceIdx)
    }

    if (msg.type === 'subscribe_logs') {
      if (!canAccess(peer, msg.runId)) {
        peer.send(JSON.stringify({ type: 'error', message: '无权访问该运行' }))
        return
      }
      const prev = subsOf(peer)
      if (prev.logRunId === msg.runId && prev.logDeviceIdx === msg.deviceIdx) return
      clearLogSubs(peer)
      // 日志订阅只挂事件通道（仅 console 类），不订阅帧、不加画面观看者计数
      onLog(peer, eventTopic(msg.runId), (payload: TopicPayloadMap['event']) => {
        if (payload.deviceIdx !== msg.deviceIdx) return
        if (payload.event.type !== 'console') return
        peer.send(JSON.stringify({ type: 'event', runId: msg.runId, deviceIdx: msg.deviceIdx, event: payload.event } as WsServerMessage))
      })
      // 「开启日志」等配置命令从日志页发起，回执必须回到这条 WS。
      // 原先只在画面 subscribe 里注册，日志页单独订阅时命令会永远等待回执。
      onLog(peer, commandResultTopic(msg.runId, msg.deviceIdx), (payload: { requestId: string; ok: boolean; error?: string; text?: string; details?: string[] }) => {
        peer.send(JSON.stringify({
          type: 'command_result', runId: msg.runId, deviceIdx: msg.deviceIdx, ...payload,
        } as WsServerMessage))
      })
      addConsoleViewer(msg.runId, msg.deviceIdx)
      const s = subsOf(peer)
      s.logRunId = msg.runId
      s.logDeviceIdx = msg.deviceIdx
      // 先补历史，再刷新实时流；complete 表示运行是否已结束（结束后不会再有实时日志）
      const run = getRunInternal(msg.runId)
      const dr = run?.devices[msg.deviceIdx]
      peer.send(JSON.stringify({
        type: 'console_history', runId: msg.runId, deviceIdx: msg.deviceIdx,
        events: getConsoleHistory(msg.runId, msg.deviceIdx),
        complete: dr ? dr.status !== 'running' : true,
        logKey: dr?.consoleLogKey,
      } as WsServerMessage))
      return
    }

    if (msg.type === 'unsubscribe_logs') {
      clearLogSubs(peer)
      return
    }
  },

  close(peer) {
    clearSubs(peer)
    clearLogSubs(peer)
  },
})
