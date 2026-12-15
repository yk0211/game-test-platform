import { artifactKey, putObject } from './s3'
import { bus, clearConsoleViewers, clearNetLatency, clearViewers, offTopic, onTopic } from './bus'
import { clearFrameCache } from './frame-cache'
import { clearConsole, takeConsoleAll, toJsonl } from './console-buffer'
import { clearFinishSignals } from './finish-signal'
import type { DeviceRun } from '#shared/types'
import type { Session } from './run-session'

/**
 * 单设备运行的生命周期 module。
 *
 * 之前 runner 的 finally 要按序协调 7 个模块的 clear*、3 个 timer、2 个 detacher、
 * bus.off、输入 map 与 console 落盘——顺序或配对漏一项就是可见 bug（viewer 残留、
 * 失败窗口回放白帧、日志未落盘）。这里把「注册资源 / 统一释放」做成唯一 interface：
 * 调用方只注册，不关心释放顺序；dispose 幂等，重复调用不产生副作用。
 *
 * timer 只登记不接管：帧循环仍需用局部变量控制 setTimeout/setInterval 的节奏，
 * 但注册后 dispose 会统一 clear，调用方不再逐个记着释放。
 */
export interface RunScopeOptions {
  runId: string
  deviceIdx: number
  dr: DeviceRun
}

type Timer = ReturnType<typeof setTimeout>

export class RunScope {
  private session: Session | null = null
  private detachers: Array<() => void | Promise<void>> = []
  private timers = new Set<Timer>()
  private disposed = false

  constructor(private readonly opts: RunScopeOptions) {}

  /** 注册 session：dispose 时最后 release */
  useSession(session: Session): Session {
    this.session = session
    return session
  }

  /** 注册一个释放动作（attachTakeover / onFatal / 输入 map 清理），dispose 时逆序执行 */
  onDispose(fn: () => void | Promise<void>): void {
    this.detachers.push(fn)
  }

  /** 登记定时器：运行时仍用局部引用控制节奏，dispose 时统一 clear */
  trackTimer(timer: Timer): Timer {
    this.timers.add(timer)
    return timer
  }

  /** 订阅 bus 事件，dispose 时自动退订（无需调用方记 off） */
  subscribe<K extends keyof import('./bus').TopicPayloadMap>(topic: string, handler: (payload: import('./bus').TopicPayloadMap[K]) => void): void {
    onTopic(topic, handler)
    this.onDispose(() => offTopic(topic, handler))
  }

  /**
   * 统一释放。顺序与旧 finally 等价：终点信号 → 采样/帧计时 → 订阅计数 →
   * 输入状态 → console 落盘 → detacher → session.release。幂等。
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const { runId, deviceIdx, dr } = this.opts

    clearFinishSignals(runId, deviceIdx)
    clearNetLatency(runId, deviceIdx)
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    if (dr.status === 'failed') clearFrameCache(runId, deviceIdx)

    clearViewers(runId, deviceIdx)
    clearConsoleViewers(runId, deviceIdx)

    try {
      const logs = takeConsoleAll(runId, deviceIdx)
      if (logs.length) {
        const key = artifactKey(runId, deviceIdx, 'console.jsonl')
        await putObject(key, toJsonl(logs), 'application/x-ndjson')
        dr.consoleLogKey = key
      }
    } catch { /* 日志落盘失败不影响运行结果 */ }
    clearConsole(runId, deviceIdx)

    for (const detach of [...this.detachers].reverse()) {
      try { await detach() } catch { /* 单个 detacher 失败不影响其余释放 */ }
    }
    await this.session?.release()
  }
}
