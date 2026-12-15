/** 删除当前账号的游戏，并级联删除该账号名下它的用例与运行记录 */
import { requireUser } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少游戏 id' })

  const games = getGamesAll()
  const idx = games.findIndex(g => g.id === id && g.ownerId === user.id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '游戏不存在' })

  // 用例：只删当前账号名下、属于该游戏的
  const cases = getCasesAll()
  const remainCases = cases.filter(c => !(c.gameId === id && c.ownerId === user.id))
  if (remainCases.length !== cases.length) saveCases(remainCases)

  // 运行记录：只删当前账号名下、使用该游戏的
  for (const run of listRunsOfOwner(user.id)) {
    if (run.gameId === id) deleteRun(run.id, user.id)
  }

  games.splice(idx, 1)
  saveGames(games)
  return { ok: true }
})
