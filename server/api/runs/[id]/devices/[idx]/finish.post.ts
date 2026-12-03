/**
 * 手动结束兜底通道：前端点「结束测试」时，除 WS 外再走一次普通 HTTP。
 *
 * 为什么要兜底：finish 原本只走 WebSocket，一旦 WS 连接异常/重连中，
 * 信号就发不出去，runner 会永远卡在 DSL 的 manual 步骤（run 一直 running）。
 * HTTP 与 runner 在同一 Nitro 进程，publishFinish 直接 emit 到全局 bus，可靠送达。
 */
import { requireUser } from '../../../../../utils/auth'
import { getRun } from '../../../../../utils/store'

export default defineEventHandler((event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  const idxRaw = getRouterParam(event, 'idx')
  const idx = Number(idxRaw)

  if (!id || !Number.isInteger(idx) || idx < 0) {
    throw createError({ statusCode: 400, statusMessage: '参数错误：需要合法的 runId 与 deviceIdx' })
  }
  const run = getRun(id, user.role === 'admin' ? undefined : user.id)
  if (!run || !run.devices[idx]) {
    throw createError({ statusCode: 404, statusMessage: '运行或设备不存在' })
  }

  publishFinish(id, idx)
  return { ok: true, runId: id, deviceIdx: idx }
})
