import type { CreateRunInput } from '#shared/types'
import { requireUser } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const body = await readBody<CreateRunInput>(event)
  if (!body.gameId || !body.caseId || !body.deviceIds?.length) {
    throw createError({ statusCode: 400, statusMessage: 'gameId、caseId、deviceIds 必填' })
  }
  // 只能运行自己账号下的游戏与用例
  if (!getGamesForUser(user.id).some(g => g.id === body.gameId)) {
    throw createError({ statusCode: 404, statusMessage: '游戏不存在' })
  }
  if (!getCasesForUser(user.id).some(c => c.id === body.caseId && c.gameId === body.gameId)) {
    throw createError({ statusCode: 404, statusMessage: '用例不存在' })
  }
  // 批量变量：只允许扁平对象 + 标量值，防止原型污染与把大对象写进运行记录
  if (body.variables !== undefined) {
    if (!Array.isArray(body.variables) || body.variables.length > 100) {
      throw createError({ statusCode: 400, statusMessage: 'variables 最多 100 组' })
    }
    for (const row of body.variables) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw createError({ statusCode: 400, statusMessage: '每组变量必须是对象' })
      }
      for (const [k, v] of Object.entries(row)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || k === '__proto__' || k === 'constructor') {
          throw createError({ statusCode: 400, statusMessage: `非法变量名：${k}` })
        }
        if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) {
          throw createError({ statusCode: 400, statusMessage: `变量 ${k} 只支持字符串/数字/布尔/null` })
        }
        if (typeof v === 'string' && v.length > 4000) {
          throw createError({ statusCode: 400, statusMessage: `变量 ${k} 过长` })
        }
      }
    }
  }
  try {
    return submitRun(body, user.id)
  } catch (err: any) {
    throw createError({ statusCode: 400, statusMessage: err.message })
  }
})
