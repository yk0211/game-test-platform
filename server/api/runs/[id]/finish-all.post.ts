/**
 * 一键结束该 run 下所有仍在运行的窗口。
 *
 * 每个窗口（DeviceRun）都有独立的 manual 步骤与结束信号，必须逐个 publishFinish。
 * 走 HTTP 直达同一 Nitro 进程的全局 bus，与单设备「结束测试」的兜底通道一致，
 * 不受前端 WebSocket 连接状态影响。
 */
import { getRun } from '../../../utils/store'
import { publishFinish } from '../../../utils/finish-signal'
import { requireUser } from '../../../utils/auth'

export default defineEventHandler((event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少运行 ID' })
  }
  const run = getRun(id, user.role === 'admin' ? undefined : user.id)
  if (!run) {
    throw createError({ statusCode: 404, statusMessage: '运行不存在' })
  }

  const targets = run.devices
    .map((d, idx) => (d.status === 'running' || d.status === 'pending' ? idx : -1))
    .filter(idx => idx >= 0)
  for (const idx of targets) publishFinish(id, idx)

  return { ok: true, runId: id, count: targets.length, deviceIdx: targets }
})
