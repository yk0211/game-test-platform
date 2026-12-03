import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Game, DeviceProfile, TestCase, RunRecord } from '#shared/types'

/** 数据根目录：容器内由 DATA_DIR 挂载，本地开发回退到项目 data/ */
function dataDir(): string {
  return process.env.DATA_DIR || join(process.cwd(), 'data')
}

function runsDir(): string {
  const d = join(dataDir(), 'runs')
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

export function newId(prefix = ''): string {
  return prefix ? `${prefix}_${randomUUID()}` : randomUUID()
}

/** 读取 JSON，文件不存在时返回 fallback */
export function readJSON<T>(name: string, fallback: T): T {
  const p = join(dataDir(), name)
  if (!existsSync(p)) return fallback
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T
  } catch (err) {
    console.error(`[store] 读取 ${name} 失败：`, err)
    return fallback
  }
}

/** 原子写：先写同目录临时文件，再 rename 覆盖，避免读到半截文件 */
export function writeJSON(name: string, value: unknown): void {
  const p = join(dataDir(), name)
  const dir = dirname(p)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, p)
}

// ---------- 配置类 ----------
export const getGames = () => readJSON<Game[]>('games.json', [])
export const saveGames = (v: Game[]) => writeJSON('games.json', v)

export const getDevices = () => readJSON<DeviceProfile[]>('devices.json', [])
export const saveDevices = (v: DeviceProfile[]) => writeJSON('devices.json', v)

export const getCases = () => readJSON<TestCase[]>('cases.json', [])
export const saveCases = (v: TestCase[]) => writeJSON('cases.json', v)

// ---------- 运行记录 ----------
/**
 * 进程内 run 对象缓存。MVP 为单进程（Nitro instance: 1），因此让所有并发设备、
 * API、WS 共享同一份 RunRecord 引用，从根上消除「各自持有旧快照 → 后写覆盖先写」
 * 导致设备卡在 running/0 事件的问题。
 */
const runCache = new Map<string, RunRecord>()

/** 落盘：把缓存中的对象序列化（调用方修改的是同一引用，故全量写即为最新状态） */
export function saveRun(run: RunRecord): void {
  runCache.set(run.id, run)
  writeJSON(join('runs', `${run.id}.json`), run)
}

export function getRun(id: string): RunRecord | null {
  const cached = runCache.get(id)
  if (cached) return cached
  const p = join(runsDir(), `${id}.json`)
  if (!existsSync(p)) return null
  try {
    const run = JSON.parse(readFileSync(p, 'utf8')) as RunRecord
    runCache.set(id, run)
    return run
  } catch {
    return null
  }
}

export function listRuns(): RunRecord[] {
  const d = runsDir()
  const ids = readdirSync(d).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''))
  // 补齐缓存中尚无的 id（外部进程写入的运行记录）
  for (const id of ids) if (!runCache.has(id)) getRun(id)
  const list = [...new Set([...ids, ...runCache.keys()])]
    .map(id => getRun(id))
    .filter((r): r is RunRecord => !!r)
    .sort((a, b) => b.createdAt - a.createdAt)
  return list
}

/** 供 startup 插件重置残留任务 */
export function markAllInterrupted(): number {
  let n = 0
  for (const run of listRuns()) {
    if (run.status === 'queued' || run.status === 'running') {
      run.status = 'interrupted'
      run.error = '服务重启，运行被中断'
      run.finishedAt = Date.now()
      for (const d of run.devices) {
        if (d.status === 'pending' || d.status === 'running') d.status = 'failed'
      }
      saveRun(run)
      n++
    }
  }
  return n
}
