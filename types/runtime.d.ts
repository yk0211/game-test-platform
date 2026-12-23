/** runtimeConfig 自定义键的类型声明，供 useRuntimeConfig() 在 strict 模式下推导 */
declare module 'nuxt/schema' {
  interface RuntimeConfig {
    dataDir: string
    recordingEnabled: boolean
    browserlessEndpoint: string
    browserlessEndpoints: string
    browserlessToken: string
    contextsPerChrome: number
    browserHealthIntervalMs: number
    s3Endpoint: string
    s3Bucket: string
    s3AccessKey: string
    s3SecretKey: string
  }
  interface PublicRuntimeConfig {
    appName: string
  }
}

export {}
