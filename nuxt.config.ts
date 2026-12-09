// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  devtools: { enabled: false },

  // 单进程部署：Nitro 只起一个实例，内存队列 / EventEmitter 才不会失效
  nitro: {
    preset: 'node-server',
    experimental: { websocket: true },
  },

  runtimeConfig: {
    // 服务端专用。这里的 process.env.* 仅在「构建阶段 / 本地 dev」求值，
    // 生产容器构建时 .dockerignore 排除了 .env，值会被固化为空串；
    // 运行时靠 deploy/compose.yaml 里的 NUXT_ 前缀变量覆盖（Nuxt 的覆盖机制只认 NUXT_ 前缀）。
    dataDir: process.env.DATA_DIR || '',
    // 录屏开关：关闭后只保留设备墙实时画面，不启动 ffmpeg、不上传 mp4。
    // 运行时用 NUXT_RECORDING_ENABLED 覆盖（true/false，默认 false）。
    recordingEnabled: false,
    // 设备 DPR 上限：把高 DPR 设备压到 2x，降低 canvas / screencast 压力。
    // 运行时用 NUXT_HIRES_DPR_CAP 覆盖；0=不限制。
    hiResDprCap: 2,
    browserlessEndpoint: process.env.BROWSERLESS_ENDPOINT || 'ws://browserless-1:3000',
    // 三个 Browserless 端点组成常驻 Chrome 池；每个 Chrome 承载多个隔离 Context。
    browserlessEndpoints: process.env.BROWSERLESS_ENDPOINTS
      || 'ws://browserless-1:3000,ws://browserless-2:3000,ws://browserless-3:3000',
    contextsPerChrome: Number(process.env.NUXT_CONTEXTS_PER_CHROME) || 6,
    browserHealthIntervalMs: Number(process.env.NUXT_BROWSER_HEALTH_INTERVAL_MS) || 10_000,
    browserlessToken: process.env.BROWSERLESS_TOKEN || '',
    s3Endpoint: process.env.S3_ENDPOINT || 'http://rustfs:9000',
    s3Bucket: process.env.S3_BUCKET || 'gametest',
    s3AccessKey: process.env.S3_ACCESS_KEY || '',
    s3SecretKey: process.env.S3_SECRET_KEY || '',
    public: {
      // 客户端无需感知，仅用于展示
      appName: '游戏多设备测试平台',
    },
  },

  app: {
    head: {
      title: '游戏多设备测试平台：多设备并行运行与接管',
      htmlAttrs: {
        lang: 'zh-CN',
        'data-type': 'software',
        'data-radius': 'soft',
        'data-buttons': 'pill',
        'data-motion': 'on',
      },
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'description', content: '为游戏测试团队提供的多设备并行运行平台：一次配置最多 6 台设备同时跑，全局最多 18 个实例，实时查看画面并手动接管。' },
        { name: 'theme-color', content: '#f4f5f2' },
      ],
      link: [
        // design-taste-frontend 的动效层按 skill 约定作为 public 下的普通样式加载
        { rel: 'stylesheet', href: '/assets/motion/motion.css' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: 'anonymous' },
        { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@75..125,400..600&family=Geist+Mono:wght@400..500&display=swap' },
      ],
    },
  },

  css: ['~/assets/system.css', '~/assets/main.css'],

  typescript: {
    strict: true,
  },
})
