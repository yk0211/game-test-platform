import { requireUser } from '../../utils/auth'

export default defineEventHandler((event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  const game = getGamesForUser(user.id).find(g => g.id === id)
  if (!game) throw createError({ statusCode: 404, statusMessage: '游戏不存在' })
  return game
})
