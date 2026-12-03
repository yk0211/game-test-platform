/** 当前登录用户 */
import { requireUser } from '../../utils/auth'

export default defineEventHandler((event) => requireUser(event))
