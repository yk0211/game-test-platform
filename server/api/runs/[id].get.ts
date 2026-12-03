/** 运行详情：仅归属用户可读，admin 可读全部 */
import { requireUser } from '../../utils/auth'
import { getRun } from '../../utils/store'

export default defineEventHandler((event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  const run = id ? getRun(id, user.role === 'admin' ? undefined : user.id) : null
  if (!run) throw createError({ statusCode: 404, statusMessage: '运行不存在' })
  return run
})
