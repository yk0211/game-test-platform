// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  devtools: { enabled: false },

  // 单进程部署：Nitro 只起一个实例，内存队列 / EventEmitter 才不会失效
  nitro: {
    preset: 'node-server',
    experimental: { websocket: true },
    // typescript 是 CJS 包，打进 ESM chunk 会因 __filename 在模块加载时崩溃（所有 API 500）。
    // 保持为运行时外部依赖，由 Node 以 CJS 方式加载。
    externals: { external: ['typescript'] },
  },

  runtimeConfig: {
    // 服务端专用。这里的 process.env.* 仅在「构建阶段 / 本地 dev」求值，
    // 生产容器构建时 .dockerignore 排除了 .env，值会被固化为空串；
    // 运行时靠 deploy/compose.yaml 里的 NUXT_ 前缀变量覆盖（Nuxt 的覆盖机制只认 NUXT_ 前缀）。
    dataDir: process.env.DATA_DIR || '',
    // 录屏开关：关闭后只保留设备墙实时画面，不启动 ffmpeg、不上传 mp4。
    // 运行时用 NUXT_RECORDING_ENABLED 覆盖（true/false，默认 false）。
    recordingEnabled: false,
    // 设备 DPR：使用 3x 高清视口与 canvas backing store。
    // 运行时用 NUXT_HIRES_DPR_CAP 覆盖；0=不限制。
    hiResDprCap: 3,
    // 实时推帧 DPR 上限：设备模拟与静态截图仍保持 hiResDprCap（3x 高清），
    // 仅实时帧按此上限降采样。默认 2x 可少编解码约 55% 像素，显著提升游戏帧率。
    // 运行时用 NUXT_FRAME_DPR_CAP 覆盖；0=不额外限制。
    frameDprCap: 2,
    // 帧源：captureScreenshot 抓帧频率，保留 2x/3x 物理像素与 JPEG 质量，不牺牲清晰度。
    // 画面持续变化可升到 maxFrameFps，连续静止降到 sparseFps。
    // maxFrameFps 原为 8 的硬顶：即使单帧编码降到 20~25ms 也只跑 8fps，解锁到 60 后由真实编码耗时决定。
    // 实时帧默认 JPEG：3x 单帧编码约 60ms，WebP 约 190ms（体积换延迟，不划算）。
    // 截图在独立 CDP 会话上执行，输入延迟优先。
    // 运行时用 NUXT_FRAME_FORMAT / NUXT_FRAME_QUALITY / NUXT_FRAME_FPS 等覆盖。
    frameFormat: 'jpeg',
    frameQuality: 78,
    frameFps: 10,
    maxFrameFps: 60,
    sparseFps: 2,
    // 有人观看时（active）画面静止的保底帧率（NUXT_ACTIVE_MIN_FPS）：
    // 原用 sparseFps=2fps，500ms 才采样一次，游戏自动播放的 100~300ms 短特效（飞刀轨迹、
    // 倒计时、发牌动画）开头半段会整段漏掉；默认 8fps 把发现延迟压到 ~125ms。
    // 无人观看（仅录屏）仍用 sparseFps 省资源。
    activeMinFps: 8,
    // 输入后禁止抓帧的静默窗口 ms（NUXT_INPUT_QUIET_MS）：默认 0。
    // canvas 抓帧异步 evaluate + Worker 编码，不占输入队列；保留静默会让手势开头/抬手后
    // 出现 120~150ms 画面盲区（滑动残影、切割轨迹全丢）。需要回退旧行为时再调大。
    inputQuietMs: 0,
    // 底图刷新间隔 ms（NUXT_BASE_REFRESH_MS）：canvas 实时帧只含游戏 iframe 主画布，顶部导航/
    // 弹窗/余额等主页面 DOM 不在其中；低频截一张整屏 JPEG 当底图，前端先铺底图再贴 canvas。
    // 点击/输入后立即补刷，内容没变不重复广播。
    baseRefreshMs: 1000,
    // 底图 JPEG 质量（NUXT_BASE_QUALITY）
    baseQuality: 70,
    // captureScreenshot 的 fromSurface：false=走页面视图抓帧（默认，避免多 Context 抓到白帧）；
    // true=从合成器 surface 抓帧，GPU 路径下可能更快，运行时用 NUXT_FRAME_FROM_SURFACE 覆盖。
    frameFromSurface: false,
    // 实时帧抓帧源：canvas=页内 canvas.toDataURL（绕开 captureScreenshot 管线，快）；
    // screenshot=CDP 截图。canvas 取不到时会自动回退 screenshot。运行时用 NUXT_FRAME_SOURCE 覆盖。
    frameSource: 'canvas',
    // canvas 取帧帧率上限（NUXT_CANVAS_MAX_FPS）：toBlob 编码已移到后台线程，但每帧仍有
    // 快照拷贝 + base64 回传占用游戏 iframe 线程，压到 30fps 给游戏渲染/输入留余量。
    // 走截图兜底时不受此上限限制。
    canvasMaxFps: 30,
    // canvas 取帧在途路数（NUXT_CANVAS_INFLIGHT）：toBlob/Worker 编码已异步，
    // 双并发可把单路 ~30fps 的吞吐提到 ~45fps；若游戏帧率被拖低可设回 1。
    canvasInflight: 1,
    // 并发在途抓帧路数：captureScreenshot 单帧约 80ms 主要是合成器/编码延迟，
    // 多路并发几乎不增加单帧耗时却能线性提高吞吐（2 路实测 26fps，3 路预期 30~35fps）。
    // 上限 4，过高会与游戏抢 GPU 反而拖低 page_fps。运行时用 NUXT_FRAME_INFLIGHT 覆盖。
    frameInflight: 3,
    browserlessEndpoint: process.env.BROWSERLESS_ENDPOINT || 'ws://browserless-1:3000',
    // 三个 Browserless 端点组成常驻 Chrome 池；每个 Chrome 承载多个隔离 Context。
    browserlessEndpoints: process.env.BROWSERLESS_ENDPOINTS
      || 'ws://browserless-1:3000,ws://browserless-2:3000,ws://browserless-3:3000',
    contextsPerChrome: Number(process.env.NUXT_CONTEXTS_PER_CHROME) || 6,
    // 多开错峰启动间隔（ms）：让先启动的窗口把静态资源填进共享缓存，降低瞬时带宽压力
    runStaggerMs: 3000,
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
