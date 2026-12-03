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
    browserlessEndpoint: process.env.BROWSERLESS_ENDPOINT || 'ws://browserless-1:3000',
    // 多实例逗号分隔，按设备序号轮询分散。留空时退回 browserlessEndpoint 单实例。
    browserlessEndpoints: process.env.BROWSERLESS_ENDPOINTS || '',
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
        { name: 'description', content: '为游戏测试团队提供的多设备并行运行平台：选择游戏、用例和设备，同时启动最多 10 个独立浏览器窗口，实时查看画面并手动接管。' },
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
