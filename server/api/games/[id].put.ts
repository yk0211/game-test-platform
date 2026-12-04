import type { Game } from '#shared/types'
import { requireUser } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少 id' })
  const body = await readBody<Partial<Game>>(event)
  const games = getGamesAll()
  const idx = games.findIndex(g => g.id === id && g.ownerId === user.id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '游戏不存在' })
  // ownerId 不可被请求体篡改
  const { ownerId: _ignored, id: _id, ...patch } = body
  games[idx] = { ...games[idx], ...patch, id, ownerId: user.id } as Game
  saveGames(games)
  return games[idx]
})
