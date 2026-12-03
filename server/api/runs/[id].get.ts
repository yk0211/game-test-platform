
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const run = id ? getRun(id) : null
  if (!run) throw createError({ statusCode: 404, statusMessage: '运行不存在' })
  return run
})
