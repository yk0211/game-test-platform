/** 设备预设按账号隔离：只返回当前账号自己的设备，首次访问自动补齐一套默认预设 */
import { requireUser } from '../../utils/auth'
import { getDevicesForUser } from '../../utils/store'
import { ensureDevicesForUser } from '../../utils/seed-devices'

export default defineEventHandler((event) => {
  const user = requireUser(event)
  ensureDevicesForUser(user.id)
  return getDevicesForUser(user.id)
})
