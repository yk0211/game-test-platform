import { requireUser } from '../../utils/auth'
import { listBusinessActions } from '../../utils/business-actions'

/**
 * 通用业务动作元数据（全局共享，与游戏无关）。
 * 只返回 id/label/params 等，script 留在服务端，前端不能拿到任意 JS 执行入口。
 */
export default defineEventHandler((event) => {
  requireUser(event)
  return { actions: listBusinessActions() }
})
