import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 设备窗口命令按钮配置。
 *
 * 配置来源优先级：
 *   1. <dataDir>/device-commands.json  —— 运行时挂载卷，可直接改、热加载（生产推荐）
 *   2. <项目根>/config/device-commands.json —— 镜像内置默认值
 *
 * 安全约定：JS 表达式只存在于服务端配置里，前端只拿到 id/label/description。
 * 客户端不能传任意表达式，避免被当作任意 JS 执行入口。
 */
export interface DeviceCommand {
  id: string
  /** 按钮文字 */
  label: string
  /** 在哪个 frame 执行：URL 子串匹配（如 "index.html"）；留空=主 frame；"*"=遍历全部 frame */
  frame?: string
  /** 将要在该 frame 上下文执行的 JS 表达式 */
  expression: string
  /** 执行超时，默认 5000ms */
  timeoutMs?: number
  /** 按钮 hover 说明 */
  description?: string
}

interface DeviceCommandConfig {
  commands: DeviceCommand[]
}

/** 缓存挂 globalThis：Nitro 可能把 utils 打进多个 chunk，各自缓存会导致热加载状态不一致 */
const g = globalThis as typeof globalThis & {
  __deviceCommandsCache?: { mtimeMs: number; file: string; config: DeviceCommandConfig }
}
if (!g.__deviceCommandsCache) g.__deviceCommandsCache = undefined

/** 校验并规范化配置，坏数据直接跳过而不是让整份配置失效 */
function normalize(raw: any): DeviceCommandConfig {
  const list = Array.isArray(raw?.commands) ? raw.commands : []
  const seen = new Set<string>()
  const commands: DeviceCommand[] = []
  for (const item of list) {
    if (!item || typeof item.id !== 'string' || typeof item.label !== 'string' || typeof item.expression !== 'string') continue
    if (seen.has(item.id)) continue
    seen.add(item.id)
    commands.push({
      id: item.id,
      label: item.label,
      expression: item.expression,
      frame: typeof item.frame === 'string' ? item.frame : undefined,
      timeoutMs: typeof item.timeoutMs === 'number' && item.timeoutMs > 0 ? item.timeoutMs : 5000,
      description: typeof item.description === 'string' ? item.description : undefined,
    })
  }
  return { commands }
}

/** 解析配置文件路径：优先 dataDir 下的可写副本，退回镜像内置默认 */
function configPath(): string {
  const dataDir = String((useRuntimeConfig() as any).dataDir || '')
  if (dataDir) {
    const runtime = resolve(dataDir, 'device-commands.json')
    if (existsSync(runtime)) return runtime
  }
  return resolve(process.cwd(), 'config/device-commands.json')
}

/** 读取命令配置（带 mtime 热加载：改完 json 立即生效，无需重启容器） */
export function getDeviceCommands(): DeviceCommandConfig {
  const file = configPath()
  try {
    if (!existsSync(file)) return { commands: [] }
    const mtimeMs = statSync(file).mtimeMs
    const cache = g.__deviceCommandsCache
    if (cache && cache.file === file && cache.mtimeMs === mtimeMs) return cache.config
    const config = normalize(JSON.parse(readFileSync(file, 'utf8')))
    g.__deviceCommandsCache = { mtimeMs, file, config }
    return config
  } catch (err: any) {
    console.error(`[device-commands] 读取配置失败 ${file}: ${err?.message || err}`)
    return { commands: [] }
  }
}

/** 按 id 查命令；找不到返回 undefined */
export function findDeviceCommand(id: string): DeviceCommand | undefined {
  return getDeviceCommands().commands.find(c => c.id === id)
}

/**
 * 前端可见的命令列表：只暴露 id/label/description，绝不泄漏 expression。
 */
export function listDeviceCommands(): Array<Pick<DeviceCommand, 'id' | 'label' | 'description'>> {
  return getDeviceCommands().commands.map(c => ({ id: c.id, label: c.label, description: c.description }))
}
