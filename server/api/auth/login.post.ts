/** 登录：校验账号密码，下发签名 Cookie */
import { getUsers, newId } from '../../utils/store'
import { verifyPassword, setSessionCookie, toPublic } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ username?: string; password?: string }>(event)
  const username = String(body?.username || '').trim().toLowerCase()
  const password = String(body?.password || '')
  if (!username || !password) throw createError({ statusCode: 400, statusMessage: '账号和密码必填' })

  const user = getUsers().find(u => u.username.toLowerCase() === username)
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw createError({ statusCode: 401, statusMessage: '账号或密码错误' })
  }

  setSessionCookie(event, user.id)
  return toPublic(user)
})
