/** Nitro 启动钩子：各步骤独立执行，避免外部服务慢/故障拖垮其它初始化。
 *  markAllInterrupted / ensureBucket 等由 Nitro 从 server/utils 自动导入
 */
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function ensureBucketWithRetry(retries = 5, delayMs = 2000): Promise<void> {
  let lastErr: unknown
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await ensureBucket()
      return
    } catch (err) {
      lastErr = err
      if (attempt < retries) {
        console.warn(`[startup] RustFS 尚未就绪（${attempt}/${retries}），${delayMs}ms 后重试`)
        await sleep(delayMs)
      }
    }
  }
  console.error('[startup] 确保 RustFS bucket 失败（web 继续启动）：', lastErr)
}

export default defineNitroPlugin(async (nitroApp) => {
  // 不依赖外部服务，必须最先执行
  try {
    const n = markAllInterrupted()
    if (n > 0) console.log(`[startup] 已将 ${n} 个残留运行标记为 interrupted`)
  } catch (err) {
    console.error('[startup] 重置残留运行失败：', err)
  }

  try {
    ensureAdmin()
  } catch (err) {
    console.error('[startup] admin 初始化失败：', err)
  }

  try {
    const seeded = seedDevicePresets()
    if (seeded > 0) console.log(`[startup] 已补齐 ${seeded} 个主流设备预设`)
  } catch (err) {
    console.error('[startup] 补齐设备预设失败：', err)
  }

  await ensureBucketWithRetry()

  try {
    await initBrowserPool()
  } catch (err) {
    console.error('[startup] 浏览器池初始化失败（任务获取时会重试）：', err)
  }

  nitroApp.hooks.hook('close', () => {
    void shutdownBrowserPool()
  })
})
