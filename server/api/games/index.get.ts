import { requireUser } from '../../utils/auth'

/** 当前账号的游戏配置（按 ownerId 隔离） */
export default defineEventHandler((event) => {
  const user = requireUser(event)
  return getGamesForUser(user.id)
})
