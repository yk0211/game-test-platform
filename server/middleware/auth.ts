/**
 * 全局鉴权中间件：
 * - 放行 /api/auth/login（登录本身）与非 API 请求（页面、静态资源由前端路由守卫处理）
 * - 其余 /api/** 必须在 event.context.user 中有用户，否则 401
 *   具体接口再用 requireUser / requireAdmin 做角色校验。
 */
export default defineEventHandler((event) => {
  const path = getRequestURL(event).pathname
  if (!path.startsWith('/api/')) return
  if (path === '/api/auth/login') return

  const user = userFromEvent(event)
  // @ts-ignore 扩展 H3Event context
  event.context.user = user
  if (!user) {
    throw createError({ statusCode: 401, statusMessage: '未登录' })
  }
})
