import { requireUser } from '../../utils/auth'

/** 当前账号的用例（按 ownerId 隔离） */
export default defineEventHandler((event) => {
  const user = requireUser(event)
  const gameId = getQuery(event).gameId as string | undefined
  const cases = getCasesForUser(user.id)
  return gameId ? cases.filter(c => c.gameId === gameId) : cases
})
