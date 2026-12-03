
export default defineEventHandler((event) => {
  const gameId = getQuery(event).gameId as string | undefined
  const cases = getCases()
  return gameId ? cases.filter(c => c.gameId === gameId) : cases
})
