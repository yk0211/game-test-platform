/** 删除当前账号名下的用例 */
import { requireUser } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少用例 id' })

  const cases = getCasesAll()
  const idx = cases.findIndex(c => c.id === id && c.ownerId === user.id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '用例不存在' })

  cases.splice(idx, 1)
  saveCases(cases)
  return { ok: true }
})
