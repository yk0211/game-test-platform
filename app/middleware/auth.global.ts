/** 全局路由守卫：未登录跳 /login，登录页本身放行；同时把用户态写入全局供顶栏使用 */
import type { UserPublic } from '#shared/types'

export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path === '/login') return

  const auth = useAuthUser()
  let user: UserPublic | null = null
  try {
    // SSR 首屏也要带上浏览器 Cookie，否则直接打开/刷新页面会被误判为未登录
    user = await useRequestFetch()<UserPublic>('/api/auth/me')
  } catch {
    user = null
  }
  auth.value = user

  if (!user) {
    return navigateTo({ path: '/login', query: { redirect: to.fullPath } })
  }
})
