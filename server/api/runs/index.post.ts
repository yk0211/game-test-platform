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
  try {
    return submitRun(body, user.id)
  } catch (err: any) {
    throw createError({ statusCode: 400, statusMessage: err.message })
  }
})
