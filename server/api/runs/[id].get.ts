/** 运行详情：仅归属用户可读，admin 可读全部 */
import { requireUser } from '../../utils/auth'
import { getRunForUser } from '../../utils/store'

export default defineEventHandler((event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  const run = id ? getRunForUser(id, user) : null
  if (!run) throw createError({ statusCode: 404, statusMessage: '运行不存在' })
  return run
})
