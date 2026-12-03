
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const game = getGames().find(g => g.id === id)
  if (!game) throw createError({ statusCode: 404, statusMessage: '游戏不存在' })
  return game
})
