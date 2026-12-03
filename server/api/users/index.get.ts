/** 成员列表（admin） */
import { requireAdmin } from '../../utils/auth'
import { getUsers } from '../../utils/store'
import { toPublic } from '../../utils/auth'

export default defineEventHandler((event) => {
  requireAdmin(event)
  return getUsers().map(toPublic)
})
