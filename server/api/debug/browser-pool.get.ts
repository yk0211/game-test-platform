import { requireAdmin } from '../../utils/auth'
import { browserPoolStatus } from '../../utils/browser-pool'

/** 浏览器池状态：验证 3 Chrome × 6 Context 与槽位回收。 */
export default defineEventHandler((event) => {
  requireAdmin(event)
  return browserPoolStatus()
})
