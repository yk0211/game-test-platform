import type { Game } from '#shared/types'
import { requireAdmin } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const body = await readBody<Partial<Game>>(event)
  if (!body.name || !body.url) throw createError({ statusCode: 400, statusMessage: 'name 和 url 必填' })

  const game: Game = {
    id: newId('game'),
    name: body.name,
    url: body.url,
    engine: body.engine || 'cocos3',
    readyCondition: body.readyCondition,
    createdAt: Date.now(),
  }
  const games = getGames()
  games.push(game)
  saveGames(games)
  return game
})
