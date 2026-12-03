import type { UserPublic } from '#shared/types'

/**
 * 全局用户态：登录页、路由守卫、顶栏读写同一份，避免 app.vue 根组件不重建导致状态陈旧。
 */
export function useAuthUser() {
  return useState<UserPublic | null>('auth-user', () => null)
}
