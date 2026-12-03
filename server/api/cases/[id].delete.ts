/** 删除用例 */
import { requireAdmin } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少用例 id' })

  const cases = getCases()
  const idx = cases.findIndex(c => c.id === id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '用例不存在' })

  cases.splice(idx, 1)
  saveCases(cases)
  return { ok: true }
})
