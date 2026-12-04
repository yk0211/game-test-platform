/** 新增成员（admin）：用户名唯一 */
import { requireAdmin } from '../../utils/auth'
import { getUsers, saveUsers, newId } from '../../utils/store'
import { hashPassword, toPublic } from '../../utils/auth'
import { ensureDevicesForUser } from '../../utils/seed-devices'
import { randomBytes } from 'node:crypto'
import type { User, UserRole } from '#shared/types'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const body = await readBody<{ username?: string; password?: string; role?: UserRole }>(event)
  const username = String(body?.username || '').trim()
  const password = String(body?.password || '')
  if (!username || !password) throw createError({ statusCode: 400, statusMessage: '账号和密码必填' })
  if (password.length < 6) throw createError({ statusCode: 400, statusMessage: '密码至少 6 位' })

  const users = getUsers()
  if (users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
    throw createError({ statusCode: 409, statusMessage: '账号已存在' })
  }

  const user: User = {
    id: `usr_${randomBytes(8).toString('hex')}`,
    username,
    passwordHash: hashPassword(password),
    role: body?.role === 'admin' ? 'admin' : 'member',
    createdAt: Date.now(),
  }
  users.push(user)
  saveUsers(users)
  // 新账号自动获得一套独立设备预设，无需重启或手工初始化
  ensureDevicesForUser(user.id)
  return toPublic(user)
})
