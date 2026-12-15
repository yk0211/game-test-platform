import type { CreateRunInput } from '#shared/types'
import { requireUser } from '../../utils/auth'
import { RunInputError, submitRun } from '../../utils/queue'

/** 创建运行：准入规则全部在 submitRun 内，这里只做鉴权与状态码映射 */
export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const body = await readBody<CreateRunInput>(event)
  try {
    return submitRun(body, user.id)
  } catch (err) {
    if (err instanceof RunInputError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
  }
})
