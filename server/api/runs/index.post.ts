import type { CreateRunInput } from '#shared/types'
import { requireUser } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const body = await readBody<CreateRunInput>(event)
  if (!body.gameId || !body.caseId || !body.deviceIds?.length) {
    throw createError({ statusCode: 400, statusMessage: 'gameId、caseId、deviceIds 必填' })
  }
  try {
    return submitRun(body, user.id)
  } catch (err: any) {
    throw createError({ statusCode: 400, statusMessage: err.message })
  }
})
