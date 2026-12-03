/**
 * 认证工具：本地账号 + 无状态签名 Cookie。
 * 依赖仅 Node 内置 crypto，不引入 DB / Redis / 第三方库。
 *
 * - 密码：scrypt 加盐哈希，落盘格式 `salt:hash`（均为 hex）
 * - 会话：HMAC-SHA256 签名的 Cookie `gt_session`，payload = base64url(JSON) + '.' + sig
 *   payload 含 uid / exp（毫秒时间戳），服务端不存 session，天然支持多进程重启。
 */
import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto'
import type { H3Event } from 'h3'
import type { User, UserPublic } from '#shared/types'
import { getUsers, saveUsers } from './store'

const COOKIE_NAME = 'gt_session'
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000 // 7 天

/** 会话签名密钥：优先环境变量，缺省时用固定开发密钥（生产必须配置 SESSION_SECRET） */
function secret(): string {
  return process.env.SESSION_SECRET || process.env.NUXT_SESSION_SECRET || 'game-test-platform-dev-secret-change-me'
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, 64).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hex] = stored.split(':')
  if (!salt || !hex) return false
  const expected = Buffer.from(hex, 'hex')
  const actual = scryptSync(password, salt, expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function b64url(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url')
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url')
}

/** 生成签名 Cookie 值 */
export function createSessionToken(userId: string): string {
  const body = b64url(JSON.stringify({ uid: userId, exp: Date.now() + SESSION_TTL }))
  return `${body}.${sign(body)}`
}

/** 校验 Cookie 值，返回 uid；过期/篡改返回 null */
export function verifySessionToken(token: string | undefined): string | null {
  if (!token) return null
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const expected = sign(body)
  // 定长比较，避免时序侧信道
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (typeof payload.uid !== 'string' || typeof payload.exp !== 'number') return null
    if (payload.exp < Date.now()) return null
    return payload.uid
  } catch {
    return null
  }
}

export function toPublic(u: User): UserPublic {
  return { id: u.id, username: u.username, role: u.role, createdAt: u.createdAt }
}

/** 直接从 Cookie 字符串解析用户（WS upgrade 用，不走 Nitro 中间件） */
export function userFromCookieHeader(cookieHeader: string | undefined): UserPublic | null {
  if (!cookieHeader) return null
  const match = cookieHeader.split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE_NAME}=`))
  const token = match ? decodeURIComponent(match.slice(COOKIE_NAME.length + 1)) : undefined
  const uid = verifySessionToken(token)
  if (!uid) return null
  const u = getUsers().find(x => x.id === uid)
  return u ? toPublic(u) : null
}

/** 从请求 Cookie 中取当前用户；未登录返回 null */
export function userFromEvent(event: H3Event): UserPublic | null {
  const token = getCookie(event, COOKIE_NAME)
  return userFromCookieHeader(token ? `${COOKIE_NAME}=${encodeURIComponent(token)}` : undefined)
}

/** 要求已登录；否则抛 401 */
export function requireUser(event: H3Event): UserPublic {
  const u = userFromEvent(event)
  if (!u) throw createError({ statusCode: 401, statusMessage: '未登录' })
  return u
}

/** 要求 admin；否则抛 403 */
export function requireAdmin(event: H3Event): UserPublic {
  const u = requireUser(event)
  if (u.role !== 'admin') throw createError({ statusCode: 403, statusMessage: '需要管理员权限' })
  return u
}

export function setSessionCookie(event: H3Event, userId: string): void {
  setCookie(event, COOKIE_NAME, createSessionToken(userId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: false, // 内部 HTTP 部署；若前置 HTTPS 反代可改为 true
    path: '/',
    maxAge: Math.floor(SESSION_TTL / 1000),
  })
}

export function clearSessionCookie(event: H3Event): void {
  deleteCookie(event, COOKIE_NAME, { path: '/' })
}

/**
 * 启动时用 ADMIN_PASSWORD 维护 admin 账号：不存在则创建，已存在则校准密码。
 * 环境变量是 admin 密码的唯一来源，修改 .env 并重启 web 即可生效。
 * 返回 true 表示账号被创建或密码被更新。
 */
export function ensureAdmin(): boolean {
  const users = getUsers()
  const password = process.env.NUXT_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || ''
  const admin = users.find(u => u.role === 'admin' || u.username === 'admin')

  if (!password) {
    if (!admin) console.warn('[auth] 未设置 ADMIN_PASSWORD 且无 admin 账号，登录不可用')
    return false
  }
  if (admin) {
    if (verifyPassword(password, admin.passwordHash)) return false
    admin.passwordHash = hashPassword(password)
    saveUsers(users)
    console.log('[auth] 已按 ADMIN_PASSWORD 重置 admin 密码')
    return true
  }
  users.push({
    id: `usr_${randomBytes(8).toString('hex')}`,
    username: 'admin',
    passwordHash: hashPassword(password),
    role: 'admin',
    createdAt: Date.now(),
  })
  saveUsers(users)
  console.log('[auth] 已创建初始管理员账号 admin')
  return true
}
