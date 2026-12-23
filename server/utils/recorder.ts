import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CDPSession } from 'playwright-core'
import { putObject } from './s3'
import { broadcastFrame } from './frame-cache'
import type { RunEvent } from '#shared/types'

/**
 * 录屏器：无损归档。
 * - 帧源：独立 CDP 会话定时抓 PNG（无损），不与实时 JPEG 帧流共用编码开销。
 * - 编码：ffmpeg 读 PNG 序列，libx264 -crf 0 + yuv444p 无损编码成 mp4。
 * - 设备墙画面仍由 push() 广播实时 JPEG 帧，与录屏彻底解耦。
 */
export class FrameRecorder {
  private ffmpeg: ChildProcess | null = null
  private outPath: string
  private finished = false
  private closePromise: Promise<void>
  private recording: boolean
  private recordTimer: ReturnType<typeof setInterval> | null = null
  private capturing = false

  constructor(
    private runId: string,
    private deviceIdx: number,
    private onEvent: ((e: RunEvent) => void) | undefined,
    recording: boolean,
    private cdp: CDPSession,
    fps = 4,
  ) {
    const dir = join(tmpdir(), 'gametest-rec')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    this.outPath = join(dir, `${runId}-${deviceIdx}-${Date.now()}.mp4`)
    this.recording = recording

    // 关闭录屏：不启动 ffmpeg，也不抓 PNG；push() 只做设备墙广播
    if (!recording) {
      this.closePromise = Promise.resolve()
      return
    }

    this.ffmpeg = spawn('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(fps), '-i', 'pipe:0',
      // 无损编码：crf 0 + yuv444p（yuv420p 有色度抽样，不是真无损）
      '-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-preset', 'ultrafast', '-crf', '0',
      // moov 前置：浏览器打开链接时能边下边播，并从 0 秒开始
      '-movflags', '+faststart',
      this.outPath,
    ], { stdio: ['pipe', 'ignore', 'pipe'] })

    let err = ''
    this.ffmpeg.stderr?.on('data', (d: Buffer) => { err += d.toString() })
    this.ffmpeg.on('error', (e) => {
      this.onEvent?.({ ts: Date.now(), level: 'error', type: 'ffmpeg', text: e.message })
    })
    // ffmpeg 提前退出后 stdin 变坏，写帧会抛 EPIPE；吞掉并告警，避免拖垮整个 web 进程
    this.ffmpeg.stdin?.on('error', (e: any) => {
      if (e?.code === 'EPIPE') return
      this.onEvent?.({ ts: Date.now(), level: 'warn', type: 'ffmpeg', text: `stdin: ${e?.message || e}` })
    })
    // 在构造时就挂好 close 监听，避免 finish() 时才注册导致事件已错过
    this.closePromise = new Promise<void>((resolve) => {
      this.ffmpeg!.once('close', () => {
        if (err) this.onEvent?.({ ts: Date.now(), level: 'warn', type: 'ffmpeg', text: err.slice(-500) })
        resolve()
      })
      this.ffmpeg!.once('error', () => resolve())
    })

    // 独立定时抓无损帧：单张在途时跳过，避免 CDP 队列堆积
    this.recordTimer = setInterval(() => void this.captureFrame(), Math.max(100, 1000 / fps))
    void this.captureFrame()
  }

  /** 定时从录屏会话抓一张 PNG 无损帧喂给编码器 */
  private async captureFrame(): Promise<void> {
    if (this.finished || this.capturing || !this.recording) return
    const stdin = this.ffmpeg?.stdin
    if (!stdin || stdin.destroyed || !stdin.writable) return
    this.capturing = true
    try {
      const shot = await this.cdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: false, captureBeyondViewport: false,
      }) as { data?: string }
      if (shot.data && !this.finished && stdin.writable) stdin.write(Buffer.from(shot.data, 'base64'))
    } catch { /* 导航瞬间可能失败，下一轮重试 */ }
    finally { this.capturing = false }
  }

  /** 接收实时 JPEG 帧：只广播给设备墙（录屏已改为独立 PNG 抓帧） */
  push(frame: Buffer, broadcast = true): void {
    if (this.finished) return
    if (broadcast) {
      // dedupe=true：画面静止（字节不变）时跳过广播，省 WS 传输与前端解码；
      // 末帧缓存仍更新，新订阅者回放不受影响。
      broadcastFrame(this.runId, this.deviceIdx, frame, true)
    }
  }

  /** 关闭编码器，等待输出，上传 RustFS，返回 S3 key */
  async finish(key: string): Promise<string | null> {
    if (this.finished) return null
    this.finished = true
    if (this.recordTimer) { clearInterval(this.recordTimer); this.recordTimer = null }
    const ff = this.ffmpeg
    if (!ff) return null

    ff.stdin?.end()
    // 兜底：10 秒后强制结束，防止 ffmpeg 卡死拖住整个 Run
    await Promise.race([
      this.closePromise,
      new Promise<void>((resolve) => setTimeout(() => {
        if (!ff.killed) ff.kill('SIGTERM')
        resolve()
      }, 10_000)),
    ])

    try {
      if (existsSync(this.outPath) && readFileSync(this.outPath).length > 0) {
        await putObject(key, readFileSync(this.outPath), 'video/mp4')
        return key
      }
    } catch (err: any) {
      this.onEvent?.({ ts: Date.now(), level: 'error', type: 'upload', text: err.message })
    } finally {
      if (existsSync(this.outPath)) rmSync(this.outPath, { force: true })
    }
    return null
  }

  abort(): void {
    if (this.recordTimer) { clearInterval(this.recordTimer); this.recordTimer = null }
    if (this.ffmpeg && !this.ffmpeg.killed) this.ffmpeg.kill('SIGKILL')
    if (existsSync(this.outPath)) rmSync(this.outPath, { force: true })
    this.finished = true
  }
}

/** 仅把帧广播给设备墙、不录屏时使用（如不需要归档的试跑） */
export function broadcastOnly(runId: string, deviceIdx: number): (frame: Buffer) => void {
  return (frame) => broadcastFrame(runId, deviceIdx, frame)
}
