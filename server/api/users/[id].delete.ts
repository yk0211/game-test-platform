/** 删除成员（admin）：不允许删除最后一个 admin，避免无人可管 */
import { requireAdmin } from '../../utils/auth'
import { getUsers, saveUsers } from '../../utils/store'

export default defineEventHandler((event) => {
  const me = requireAdmin(event)
  const id = getRouterParam(event, 'id')
  const users = getUsers()
  const target = users.find(u => u.id === id)
  if (!target) throw createError({ statusCode: 404, statusMessage: '成员不存在' })
  if (target.id === me.id) throw createError({ statusCode: 400, statusMessage: '不能删除当前登录账号' })
  if (target.role === 'admin' && users.filter(u => u.role === 'admin').length <= 1) {
    throw createError({ statusCode: 400, statusMessage: '不能删除最后一个管理员' })
  }
  saveUsers(users.filter(u => u.id !== id))
  return { ok: true }
})
