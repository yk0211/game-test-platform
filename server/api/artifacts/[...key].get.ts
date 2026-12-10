/**
 * 产物下载：从 RustFS 读取对象并以流代理给浏览器。
 *
 * 不能用预签名 URL 302 跳转——那种 URL 指向容器内网地址（http://rustfs:9000），
 * 当浏览器与运行机器不在同一台、无法解析 rustfs 主机名时会加载失败。
 * 改为 web 进程代理：浏览器只访问 web 的 :3000，RustFS 内网地址仅服务端可见。
 */
import { requireUser } from '../../utils/auth'
import { getRun } from '../../utils/store'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const key = getRouterParam(event, 'key')
  if (!key) throw createError({ statusCode: 400, statusMessage: '缺少 key' })

  // 只允许 runs/<runId>/... 前缀（本平台产物）
  const parts = key.split('/')
  if (parts[0] !== 'runs' || !parts[1]) {
    throw createError({ statusCode: 403, statusMessage: '禁止访问该路径' })
  }
  // 校验 runId 归属：成员只能读自己的产物，admin 可读全部
  const run = getRun(parts[1], user.role === 'admin' ? undefined : user.id)
  if (!run) throw createError({ statusCode: 403, statusMessage: '禁止访问该产物' })

  try {
    const body = await getObjectBody(key)
    if (!body) throw createError({ statusCode: 404, statusMessage: '产物不存在' })

    // 按扩展名设置 Content-Type，确保 <img> / <video> 能正确渲染
    const ext = key.split('.').pop()?.toLowerCase()
    const contentType: Record<string, string> = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      png: 'image/png',
      webm: 'video/webm',
      mp4: 'video/mp4',
    }
    setHeader(event, 'Content-Type', contentType[ext || ''] || 'application/octet-stream')
    setHeader(event, 'Cache-Control', 'public, max-age=3600')

    // SDK 在 Node 下返回 Readable 流，Nitro 直接流式响应，web 进程不缓冲整文件
    return body
  } catch (err: any) {
    if (err?.statusCode) throw err
    // NoSuchKey 等底层错误统一转成 404，避免把内网细节暴露给浏览器
    throw createError({ statusCode: 404, statusMessage: '产物不存在或读取失败' })
  }
})
