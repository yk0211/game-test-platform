import type { CreateRunInput } from '#shared/types'

export default defineEventHandler(async (event) => {
  const body = await readBody<CreateRunInput>(event)
  if (!body.gameId || !body.caseId || !body.deviceIds?.length) {
    throw createError({ statusCode: 400, statusMessage: 'gameId、caseId、deviceIds 必填' })
  }
  try {
    return submitRun(body)
  } catch (err: any) {
    throw createError({ statusCode: 400, statusMessage: err.message })
  }
})
