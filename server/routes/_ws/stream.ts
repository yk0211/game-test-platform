import type { WsClientMessage, WsServerMessage, RunEvent, DeviceStatus, UserPublic } from '#shared/types'
import { publishFinish } from '../../utils/finish-signal'
import { userFromCookieHeader } from '../../utils/auth'
import { getRun } from '../../utils/store'
import { takeoverResultTopic } from '../../utils/bus'

/** WS 握手时解析出的用户，挂在 peer 上，后续所有消息按它做归属校验 */
function userOf(peer: any): UserPublic | null {
  return peer.__user || null
}

/** 校验该用户是否有权访问这个 run：成员只能碰自己的，admin 全部放行 */
function canAccess(peer: any, runId: string): boolean {
  const user = userOf(peer)
  if (!user) return false
  const run = getRun(runId, user.role === 'admin' ? undefined : user.id)
  return !!run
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
}

function subsOf(peer: any): PeerSubs {
  if (!peer.__subs) peer.__subs = { topics: [], handlers: [] } as PeerSubs
  return peer.__subs as PeerSubs
}

function clearSubs(peer: any) {
  const s = subsOf(peer)
  s.handlers.forEach((h, i) => {
    const topic = s.topics[i]
    if (topic) bus.off(topic, h)
  })
  s.topics = []
  s.handlers = []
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
      clearSubs(peer)
      // 1. 帧：二进制直发
      on(peer, frameTopic(msg.runId, msg.deviceIdx), (frame: Buffer) => peer.send(frame))
      // 1b. 回放末帧：新订阅者（含运行结束后打开、切回 tab）立即拿到最后一帧，
      //     不再因纯实时流不重放而黑屏。注册监听后再发，随后若有新帧会自然覆盖。
      const last = getLastFrame(msg.runId, msg.deviceIdx)
      if (last) peer.send(last)
      // 2. 事件：JSON
      on(peer, eventTopic(msg.runId), (payload: { runId: string; deviceIdx: number; event: RunEvent }) => {
        if (payload.deviceIdx !== msg.deviceIdx) return
        peer.send(JSON.stringify({ type: 'event', runId: msg.runId, deviceIdx: msg.deviceIdx, event: payload.event } as WsServerMessage))
      })
      // 3. 状态：JSON
      on(peer, statusTopic(msg.runId), (payload: { runId: string; status: DeviceStatus }) => {
        peer.send(JSON.stringify({ type: 'status', runId: msg.runId, deviceIdx: msg.deviceIdx, status: payload.status } as WsServerMessage))
      })
      // 4. 接管执行回执：网络切换成功后更新 UI，失败时保留原状态
      on(peer, takeoverResultTopic(msg.runId, msg.deviceIdx), (payload: { requestId: string; ok: boolean; error?: string }) => {
        peer.send(JSON.stringify({
          type: 'takeover_result', runId: msg.runId, deviceIdx: msg.deviceIdx, ...payload,
        } as WsServerMessage))
      })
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

    if (msg.type === 'finish') {
      if (!canAccess(peer, msg.runId)) return
      publishFinish(msg.runId, msg.deviceIdx)
    }
  },

  close(peer) {
    clearSubs(peer)
  },
})
