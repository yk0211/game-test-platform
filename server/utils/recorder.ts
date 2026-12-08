import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { putObject } from './s3'
import { broadcastFrame } from './frame-cache'
import type { RunEvent } from '#shared/types'

/**
 * 录屏器：复用 screencast 的 JPEG 帧，一路推给 WS 设备墙，
 * 一路喂给 ffmpeg 编码成 mp4，结束后上传 RustFS。
 * 不假设固定帧率（Obscura 场景也可复用），用 -framerate 12 作为输入基准。
 */
export class FrameRecorder {
  private ffmpeg: ChildProcess | null = null
  private outPath: string
  private frameCount = 0
  private finished = false
  private closePromise: Promise<void>
  private recording: boolean

  constructor(
    private runId: string,
    private deviceIdx: number,
    private onEvent?: (e: RunEvent) => void,
    recording = true,
  ) {
    const dir = join(tmpdir(), 'gametest-rec')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    this.outPath = join(dir, `${runId}-${deviceIdx}-${Date.now()}.mp4`)
    this.recording = recording

    // 关闭录屏：不启动 ffmpeg，push() 只做设备墙广播，设备墙画面与录屏彻底解耦
    if (!recording) {
      this.closePromise = Promise.resolve()
      return
    }

    this.ffmpeg = spawn('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', '12', '-i', 'pipe:0',
      // libx264 + yuv420p 要求宽高为偶数；pad 到最近偶数，兼容 393×852 这类奇数视口
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-crf', '28',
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
  }

  /**
   * 接收一帧 JPEG：按需广播给设备墙，再按需喂给编码器。
   *
   * @param broadcast 是否把这一帧推给前台。高清模式下必须为 false：
   *   screencast 是 1x CSS 帧，若与 captureScreenshot 的 2x/3x 帧交替广播，
   *   canvas 会在两种清晰度之间反复重绘，表现为文字持续闪烁。
   *   末帧缓存由高清帧自己更新，关闭广播不会让新订阅者黑屏。
   */
  push(frame: Buffer, broadcast = true): void {
    if (this.finished) return
    if (broadcast) {
      // broadcastFrame 内部既广播也缓存末帧，供新订阅者回放
      broadcastFrame(this.runId, this.deviceIdx, frame)
    }
    if (!this.recording) return
    if (!this.ffmpeg?.stdin || this.ffmpeg.stdin.destroyed || !this.ffmpeg.stdin.writable) return
    if (this.frameCount % 2 === 0) {
      // 录屏按 12fps 取样，设备墙按全帧推，降低编码压力
      this.ffmpeg.stdin.write(frame)
    }
    this.frameCount++
  }

  /** 关闭编码器，等待输出，上传 RustFS，返回 S3 key */
  async finish(key: string): Promise<string | null> {
    if (this.finished) return null
    this.finished = true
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
    if (this.ffmpeg && !this.ffmpeg.killed) this.ffmpeg.kill('SIGKILL')
    if (existsSync(this.outPath)) rmSync(this.outPath, { force: true })
    this.finished = true
  }
}

/** 仅把帧广播给设备墙、不录屏时使用（如不需要归档的试跑） */
export function broadcastOnly(runId: string, deviceIdx: number): (frame: Buffer) => void {
  return (frame) => broadcastFrame(runId, deviceIdx, frame)
}

