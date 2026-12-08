import { requireUser } from '../utils/auth'
import { listDeviceCommands } from '../utils/device-commands'

/**
 * 设备窗口命令按钮列表。
 * 只返回 id / label / description，JS 表达式留在服务端，避免前端拿到任意执行入口。
 * 需要登录后才能看到（按钮本身执行时还会再做一次 run 归属校验）。
 */
export default defineEventHandler((event) => {
  requireUser(event)
  return { commands: listDeviceCommands() }
})
