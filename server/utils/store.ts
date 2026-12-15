import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Game, DeviceProfile, TestCase, RunRecord, User, UserPublic } from '#shared/types'

/** 数据根目录：容器内由 DATA_DIR 挂载，本地开发回退到项目 data/ */
function dataDir(): string {
  return process.env.DATA_DIR || join(process.cwd(), 'data')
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

// ---------- 账号 ----------
export const getUsers = () => readJSON<User[]>('users.json', [])
export const saveUsers = (v: User[]) => writeJSON('users.json', v)

// ---------- 配置类 ----------
export const getGames = () => readJSON<Game[]>('games.json', [])
export const saveGames = (v: Game[]) => writeJSON('games.json', v)

export const getDevices = () => readJSON<DeviceProfile[]>('devices.json', [])
export const saveDevices = (v: DeviceProfile[]) => writeJSON('devices.json', v)
/** 设备预设也按账号归属；读取全量时补齐旧数据的 ownerId */
export function getDevicesAll(): DeviceProfile[] {
  const all = getDevices()
  if (migrateOwners(all)) saveDevices(all)
  return all
}
export const getDevicesForUser = (ownerId: string): DeviceProfile[] =>
  getDevicesAll().filter(d => d.ownerId === ownerId)

export const getCases = () => readJSON<TestCase[]>('cases.json', [])
export const saveCases = (v: TestCase[]) => writeJSON('cases.json', v)

/**
 * 游戏/用例按账号归属。旧数据没有 ownerId，首次读取时统一归到 admin，
 * 避免升级后所有人的配置都消失。
 */
function migrateOwners<T extends { ownerId?: string }>(items: T[]): boolean {
  const adminId = getUsers().find(u => u.role === 'admin')?.id
  if (!adminId) return false
  let changed = false
  for (const item of items) {
    if (!item.ownerId) { item.ownerId = adminId; changed = true }
  }
  return changed
}

/** 返回全量配置（已补齐旧数据归属），写接口修改后必须 saveGames/saveCases 全量保存 */
export function getGamesAll(): Game[] {
  const all = getGames()
  if (migrateOwners(all)) saveGames(all)
  return all
}
export function getCasesAll(): TestCase[] {
  const all = getCases()
  if (migrateOwners(all)) saveCases(all)
  return all
}
export const getGamesForUser = (ownerId: string): Game[] => getGamesAll().filter(g => g.ownerId === ownerId)
export const getCasesForUser = (ownerId: string): TestCase[] => getCasesAll().filter(c => c.ownerId === ownerId)

// ---------- 运行记录 ----------
/**
 * 进程内 run 对象缓存。MVP 为单进程（Nitro instance: 1），因此让所有并发设备、
 * API、WS 共享同一份 RunRecord 引用，从根上消除「各自持有旧快照 → 后写覆盖先写」
 * 导致设备卡在 running/0 事件的问题。
 */
const runCache = new Map<string, RunRecord>()
/** 运行记录含完整事件数组，长期不淘汰会持续吃内存；只淘汰已收尾的运行，活跃运行永不逐出 */
const MAX_RUN_CACHE = 32

function evictRunCache(): void {
  if (runCache.size <= MAX_RUN_CACHE) return
  for (const [id, cached] of runCache) {
    if (cached.status === 'running' || cached.status === 'queued') continue
    runCache.delete(id)
    if (runCache.size <= MAX_RUN_CACHE) break
  }
}

/** 落盘：把缓存中的对象序列化（调用方修改的是同一引用，故全量写即为最新状态） */
export function saveRun(run: RunRecord): void {
  runCache.set(run.id, run)
  evictRunCache()
  writeJSON(join('runs', run.ownerId, `${run.id}.json`), run)
}

/** 删除某账号名下的运行记录（级联删除游戏时使用） */
export function deleteRun(id: string, ownerId: string): void {
  runCache.delete(id)
  try { unlinkSync(join(dataDir(), 'runs', ownerId, `${id}.json`)) } catch { /* 文件不存在忽略 */ }
}

/**
 * 从缓存或磁盘取 run，不做归属校验。runner / queue 等进程内可信代码用。
 * 接口名显式带 Internal：HTTP / WS 侧不得使用，否则越权。
 */
export function getRunInternal(id: string): RunRecord | null {
  let run = runCache.get(id)
  if (!run) {
    const p = join(dataDir(), 'runs')
    for (const dir of existsSync(p) ? readdirSync(p) : []) {
      const fp = join(p, dir, `${id}.json`)
      if (!existsSync(fp)) continue
      try {
        run = JSON.parse(readFileSync(fp, 'utf8')) as RunRecord
        runCache.set(id, run)
        evictRunCache()
        break
      } catch { /* 跳过损坏文件 */ }
    }
  }
  return run ?? null
}

/**
 * 面向 HTTP / WS 的读取：归属校验收在模块内部，调用方只需传 user。
 * admin 可读全部，成员只读自己的；不再有「省略 ownerId 即后门」的二义参数。
 */
export function getRunForUser(id: string, user: UserPublic): RunRecord | null {
  if (user.role !== 'admin') {
    // 成员只读自己的目录，省掉遍历所有用户目录；拼接路径避免 runsDir 的 mkdir 副作用
    const fp = join(dataDir(), 'runs', user.id, `${id}.json`)
    if (!existsSync(fp)) return null
    const cached = runCache.get(id)
    if (cached) return cached.ownerId === user.id ? cached : null
  }
  const run = getRunInternal(id)
  return run && (user.role === 'admin' || run.ownerId === user.id) ? run : null
}

/** 列出某用户可见的运行记录；admin 传 all=true 可列出全部 */
export function listRunsForUser(user: UserPublic, all = false): RunRecord[] {
  const base = join(dataDir(), 'runs')
  if (!existsSync(base)) return []
  const dirs = user.role === 'admin' && all
    ? readdirSync(base).filter(d => statSync(join(base, d)).isDirectory())
    : [user.id]
  return listRunsIn(dirs).sort((a, b) => b.createdAt - a.createdAt)
}

/** 列出某账号名下的运行记录（内部可信按 ownerId 过滤，用于级联删除等） */
export function listRunsOfOwner(ownerId: string): RunRecord[] {
  return listRunsIn([ownerId]).sort((a, b) => b.createdAt - a.createdAt)
}

/** 遍历全部用户目录（startup / 全局统计用），不暴露魔法字符串给调用方 */
export function listAllRuns(): RunRecord[] {
  const base = join(dataDir(), 'runs')
  if (!existsSync(base)) return []
  return listRunsIn(readdirSync(base).filter(d => statSync(join(base, d)).isDirectory()))
}

function listRunsIn(dirs: string[]): RunRecord[] {
  const base = join(dataDir(), 'runs')
  const list: RunRecord[] = []
  for (const dir of dirs) {
    const d = join(base, dir)
    if (!existsSync(d)) continue
    const ids = readdirSync(d).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''))
    for (const id of ids) {
      const run = getRunInternal(id)
      if (run && run.ownerId === dir) list.push(run)
    }
  }
  return list
}

/** 统计用户活跃实例：queued/running 运行中 pending/running 的设备 */
export function countActiveInstancesForUser(ownerId: string): number {
  return listRunsOfOwner(ownerId)
    .filter(run => run.status === 'queued' || run.status === 'running')
    .reduce((total, run) => total + run.devices.filter(d => d.status === 'pending' || d.status === 'running').length, 0)
}

/** 统计全局活跃实例 */
export function countActiveInstances(): number {
  return listAllRuns()
    .filter(run => run.status === 'queued' || run.status === 'running')
    .reduce((total, run) => total + run.devices.filter(d => d.status === 'pending' || d.status === 'running').length, 0)
}

/** 供 startup 插件重置残留任务：遍历所有用户目录 */
export function markAllInterrupted(): number {
  let n = 0
  for (const run of listAllRuns()) {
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
