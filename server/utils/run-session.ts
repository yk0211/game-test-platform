import type { BrowserContext, Page, CDPSession } from 'playwright-core'

/** 一个已租用的隔离 Context 及其三条 CDP 会话。只归还 Context；Chrome 实例由池拥有。 */
export interface Session {
  context: BrowserContext
  page: Page
  /** 输入 / 网络 / 视口控制用 */
  cdp: CDPSession
  /** 截图专用会话：captureScreenshot 编码慢，独立出去避免与输入共用 CDP 队列造成点击延迟 */
  captureCdp: CDPSession
  /** 录屏专用会话：独立抓 PNG 无损帧，不与实时帧流互相占用 CDP 队列 */
  recordCdp: CDPSession
  endpoint: string
  /** 只归还 Context；Chrome 实例由池拥有，任务不得关闭 */
  release: () => Promise<void>
  /** 所属 Chrome 实例失效时通知任务 */
  onFatal: (listener: (reason: string) => void) => () => void
}
