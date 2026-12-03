/**
 * 手动捕获：运行详情页设备墙点击「截图 / 录屏」后，前端把 canvas 画面
 * 以二进制 POST 上来，这里落盘到 RustFS 并挂到对应设备的产物上。
 *
 * 与 DSL 自动截图/自动录屏解耦：用户点哪一路就存哪一路，运行中和结束后都可用。
 * query.kind = screenshot | video
 */
import { requireUser } from '../../../../../utils/auth'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  const idxRaw = getRouterParam(event, 'idx')
  const kind = getQuery(event).kind as 'screenshot' | 'video'
  const idx = Number(idxRaw)

  if (!id || !Number.isInteger(idx) || idx < 0 || (kind !== 'screenshot' && kind !== 'video')) {
    throw createError({ statusCode: 400, statusMessage: '参数错误：需要 kind=screenshot|video' })
  }

  const run = getRun(id, user.role === 'admin' ? undefined : user.id)
  const dr = run?.devices[idx]
  if (!run || !dr) throw createError({ statusCode: 404, statusMessage: '运行或设备不存在' })

  const buf = await readRawBody(event, false)
  if (!buf || buf.length === 0) throw createError({ statusCode: 400, statusMessage: '捕获数据为空' })

  const ts = Date.now()
  const ext = kind === 'video' ? 'webm' : 'jpg'
  const contentType = kind === 'video' ? 'video/webm' : 'image/jpeg'
  const key = artifactKey(id, idx, `capture-${ts}.${ext}`)
  await putObject(key, buf, contentType)

  if (kind === 'screenshot') dr.screenshots.push(key)
  else dr.videoKey = key

  bus.emit(eventTopic(id), {
    runId: id,
    deviceIdx: idx,
    event: {
      ts,
      level: 'info',
      type: 'capture',
      text: `${kind === 'video' ? '录屏' : '截图'}已保存：${key}`,
    },
  })
  saveRun(run)
  return { key }
})
