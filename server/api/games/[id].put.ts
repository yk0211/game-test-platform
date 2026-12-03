import type { Game } from '#shared/types'
import { requireAdmin } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少 id' })
  const body = await readBody<Partial<Game>>(event)
  const games = getGames()
  const idx = games.findIndex(g => g.id === id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '游戏不存在' })
  games[idx] = { ...games[idx], ...body, id } as Game
  saveGames(games)
  return games[idx]
})
