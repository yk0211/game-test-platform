/** 当前用户的运行记录；admin 可用 ?all=1 查看全部 */
import { requireUser } from '../../utils/auth'
import { listRunsForUser } from '../../utils/store'

export default defineEventHandler((event) => {
  const user = requireUser(event)
  const all = getQuery(event).all === '1' && user.role === 'admin'
  return listRunsForUser(user, all)
})
