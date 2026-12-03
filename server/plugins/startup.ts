/** Nitro 启动钩子：确保 RustFS bucket 存在；重置上次进程残留的运行任务
 *  markAllInterrupted / ensureBucket 由 Nitro 从 server/utils 自动导入
 */
export default defineNitroPlugin(async () => {
  try {
    // 用 ADMIN_PASSWORD 创建/校准 admin 密码（幂等）
    ensureAdmin()

    // 幂等补齐主流设备预设（seed 不依赖 RustFS，放在 bucket 初始化前）
    const seeded = seedDevicePresets()
    if (seeded > 0) console.log(`[startup] 已补齐 ${seeded} 个主流设备预设`)

    await ensureBucket()
    const n = markAllInterrupted()
    if (n > 0) console.log(`[startup] 已将 ${n} 个残留运行标记为 interrupted`)
  } catch (err) {
    // RustFS 暂时不可达不应阻止 web 启动，运行时上传会再报错
    console.error('[startup] 初始化失败（RustFS 可能未就绪）：', err)
  }
})
