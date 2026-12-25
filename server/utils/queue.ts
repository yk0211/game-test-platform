import PQueue from 'p-queue'
import { browserPoolCapacity } from './browser-pool'
import { getRunInternal, saveRun, newId, getGamesForUser, getCasesForUser, getDevicesForUser, countActiveInstances, countActiveInstancesForUser } from './store'
import { executeDeviceRun } from './runner'
import { clearFinishSignals } from './finish-signal'
import { findBusinessAction } from './business-actions'
import { MAX_ACTIVE_INSTANCES_PER_USER, MAX_INSTANCES_PER_RUN, MAX_TOTAL_ACTIVE_INSTANCES, type CreateRunInput, type RunRecord, type DeviceRun, type RunVariables } from '#shared/types'

/**
 * 内存队列：并发上限 = 3 个 Chrome × 6 Context = 18。
 * 用 p-queue 而非 BullMQ，代价是进程重启后 queued/running 任务丢失（由 startup 插件标记 interrupted）。
 * 队列是内部实现：唯一准入点是 submitRun，外部不得绕过校验直接 add 任务。
 */
const queue = new PQueue({ concurrency: Math.max(1, browserPoolCapacity()) })

/** 带 HTTP 状态码的准入错误：API 层只做 transport，状态码由规则决定 */
export class RunInputError extends Error {
  constructor(message: string, readonly statusCode: 400 | 404 = 400) {
    super(message)
  }
}

function ensure(cond: unknown, message: string, statusCode: 400 | 404 = 400): asserts cond {
  if (!cond) throw new RunInputError(message, statusCode)
}

/**
 * 创建运行的全部准入规则：请求体形状、归属、变量格式、配额。
 * 深化的 seam——API 不再自行校验，新入口也无法绕过。
 */
function validateCreateRunInput(input: CreateRunInput, ownerId: string) {
  ensure(input.gameId && input.caseId && input.deviceIds?.length, 'gameId、caseId、deviceIds 必填')
  ensure(getGamesForUser(ownerId).some(g => g.id === input.gameId), '游戏不存在', 404)
  ensure(getCasesForUser(ownerId).some(c => c.id === input.caseId && c.gameId === input.gameId), '用例不存在', 404)

  if (input.variables !== undefined) {
    ensure(Array.isArray(input.variables) && input.variables.length <= 100, 'variables 最多 100 组')
    for (const row of input.variables) {
      ensure(row && typeof row === 'object' && !Array.isArray(row), '每组变量必须是对象')
      for (const [k, v] of Object.entries(row)) {
        ensure(/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && k !== '__proto__' && k !== 'constructor', `非法变量名：${k}`)
        ensure(v === null || ['string', 'number', 'boolean'].includes(typeof v), `变量 ${k} 只支持字符串/数字/布尔/null`)
        ensure(typeof v !== 'string' || v.length <= 4000, `变量 ${k} 过长`)
      }
    }
  }
}

/** 每个设备画像展开的窗口数：默认 1，范围 1–6 */
function resolveInstances(raw: number | undefined): number {
  if (raw === undefined) return 1
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > MAX_INSTANCES_PER_RUN) {
    throw new Error(`每设备窗口数需在 1–${MAX_INSTANCES_PER_RUN} 之间`)
  }
  return n
}

/**
 * 批量变量与展开后的实例一一对应：非空时元素个数必须等于 设备数 × 窗口数。
 */
function alignVariables(
  rows: RunVariables[] | undefined,
  deviceCount: number,
  instances: number,
): RunVariables[] | undefined {
  if (!rows?.length) return undefined
  const total = deviceCount * instances
  if (rows.length !== total) {
    throw new Error(`批量变量数量 ${rows.length} 与实例数 ${total} 不一致（${deviceCount} 台 × ${instances} 窗口）：每个实例需且仅需一组变量`)
  }
  return rows
}

/** 用例 YAML 是否包含登录业务动作节点（- action: 后紧跟 id: login） */
function caseHasLoginAction(yaml: string): boolean {
  return (
    /-\s*action:\s*\n\s+id:\s*['"]?login['"]?\s*(?:\n|$)/.test(yaml) ||
    /-\s*action:\s*\{[^}]*\bid:\s*['"]?login['"]?/.test(yaml)
  )
}

/**
 * 用例配置了登录业务动作时，每个实例都必须有批量变量提供账号（及登录动作其它必填参数）；
 * 否则运行到该步骤会因缺少 account 失败，在准入阶段直接拦下。
 */
function validateLoginVariables(input: CreateRunInput, caseYaml: string | undefined) {
  if (!caseYaml || !caseHasLoginAction(caseYaml)) return
  const rows = input.variables
  if (!rows?.length) {
    throw new RunInputError('运行步骤包含登录动作：必须先填写批量变量（每个实例一组，含 account）')
  }
  const required = (findBusinessAction('login')?.params || [])
    .filter(p => p.required)
    .map(p => p.name)
  for (let i = 0; i < rows.length; i++) {
    for (const name of required) {
      const v = rows[i]![name]
      if (v === undefined || v === null || String(v).trim() === '') {
        throw new RunInputError(`批量变量第 ${i + 1} 组缺少登录动作必填字段 ${name}`)
      }
    }
  }
}

/** 提交一次运行：落盘 RunRecord，然后把每个窗口作为一个独立子任务入队 */
export function submitRun(input: CreateRunInput, ownerId: string): RunRecord {
  validateCreateRunInput(input, ownerId)
  validateLoginVariables(input, getCasesForUser(ownerId).find(c => c.id === input.caseId)?.yaml)
  // 只从当前账号自己的设备预设里选，防止跨账号引用设备 ID
  const devices = getDevicesForUser(ownerId)
  const selected = input.deviceIds
    .map(id => devices.find(d => d.id === id))
    .filter((d): d is NonNullable<typeof d> => !!d)

  if (!selected.length) throw new Error('未选择任何有效设备')

  const instances = resolveInstances(input.instances)
  // 一个实例 = 一个隔离 Context，多个 Context 共享少量常驻 Chrome
  const expanded = selected.flatMap(device =>
    Array.from({ length: instances }, (_, instanceIndex) => ({ device, instanceIndex })),
  )
  if (expanded.length > MAX_INSTANCES_PER_RUN) {
    throw new Error(`单次最多创建 ${MAX_INSTANCES_PER_RUN} 个实例，当前 ${selected.length} 台 × ${instances} 窗口 = ${expanded.length}`)
  }
  const variables = alignVariables(input.variables, selected.length, instances)
  const activeForUser = countActiveInstancesForUser(ownerId)
  if (activeForUser + expanded.length > MAX_ACTIVE_INSTANCES_PER_USER) {
    throw new Error(
      `活跃实例已达上限：当前 ${activeForUser} 个，本次需 ${expanded.length} 个，最多 ${MAX_ACTIVE_INSTANCES_PER_USER} 个；请等待现有运行结束`,
    )
  }
  const activeTotal = countActiveInstances()
  if (activeTotal + expanded.length > MAX_TOTAL_ACTIVE_INSTANCES) {
    throw new Error(
      `系统活跃实例已达上限：当前 ${activeTotal} 个，本次需 ${expanded.length} 个，最多 ${MAX_TOTAL_ACTIVE_INSTANCES} 个；请稍后重试`,
    )
  }

  const run: RunRecord = {
    id: newId('run'),
    ownerId,
    gameId: input.gameId,
    caseId: input.caseId,
    deviceIds: input.deviceIds,
    instances,
    status: 'queued',
    createdAt: Date.now(),
    devices: expanded.map(({ device, instanceIndex }, idx) => ({
      name: instances > 1 ? `${device.name} #${instanceIndex + 1}` : device.name,
      status: 'pending' as const,
      deviceId: device.id,
      sourceDeviceId: device.id,
      instanceIndex,
      variables: variables?.[idx],
      actionResults: [],
      screenshots: [],
      events: [],
    })) as DeviceRun[],
  }
  saveRun(run)

  // 单设备硬超时：防止某个 CDP 调用永久挂起，拖住整个 run 不汇总。
  // 但含 manual（人工接管）步骤的用例，时间由用户掌控，不能设超时——否则长时间手工测试会被掐断。
  const testCase = getCasesForUser(ownerId).find(c => c.id === input.caseId)
  const hasManual = !!testCase && /(^|\n)\s*-\s*manual\b/.test(testCase.yaml)
  const DEVICE_HARD_TIMEOUT = 5 * 60_000
  // 多开错峰启动：先开的窗口先把静态资源填进共享缓存，后续窗口直接命中，
  // 同时避免同一瞬间拉起多个 Context 造成带宽/CDP 冲击。0 表示关闭错峰。
  const staggerMs = Math.max(0, Number((useRuntimeConfig() as any).runStaggerMs ?? 3000))

  // 每个设备任务独立跟踪，避免用全局 onIdle() 误判其它并发运行的 run。
  // 关键：超时计时从「任务真正拿到执行槽」起算，排队等待队列的时间不计入。
  // 否则并发占满时，排在后面的窗口会在还没开始前就被误判为「设备运行硬超时」。
  const guarded = expanded.map(({ device }, idx) => {
    let signalStart!: () => void
    const started = new Promise<void>(resolve => { signalStart = resolve })

    const task = queue.add(async () => {
      // 错峰期间仍占用队列槽，但硬超时从信号发出后才计时，不把等待算进设备运行时间
      if (staggerMs > 0 && idx > 0) {
        await new Promise(resolve => setTimeout(resolve, staggerMs * Math.min(idx, 5)))
      }
      signalStart() // 拿到执行槽且错峰结束，此刻才开始计时
      try {
        await executeDeviceRun(run.id, idx, device)
      } catch (err: any) {
        // executeDeviceRun 内部已捕获大部分异常，这里兜底队列层异常
        const latest = getRunInternal(run.id)
        const dr = latest?.devices[idx]
        if (!latest || !dr) return
        dr.status = 'failed'
        dr.error = err?.message || String(err)
        dr.finishedAt = dr.finishedAt || Date.now()
        saveRun(latest)
      }
    })

    if (hasManual) return task // 人工测试：完全不设硬超时

    return (async () => {
      await started
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          task,
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              const latest = getRunInternal(run.id)
              const dr = latest?.devices[idx]
              if (dr && (dr.status === 'running' || dr.status === 'pending')) {
                dr.status = 'failed'
                dr.error = `设备运行硬超时（${DEVICE_HARD_TIMEOUT / 1000}s）`
                dr.finishedAt = Date.now()
                saveRun(latest!)
              }
              // 只让汇总不再等待；底层任务仍占着队列槽，不能提前释放，
              // 否则队列会把槽分给新任务，造成实际并发超过上限。
              resolve()
            }, DEVICE_HARD_TIMEOUT)
          }),
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    })()
  })

  // 本 run 的所有子任务结束后才汇总状态（用 guarded，超时任务也会被计入）
  void Promise.allSettled(guarded).then(() => {
    const latest = getRunInternal(run.id)
    if (!latest || latest.status === 'interrupted') return
    // 汇总时把仍非终态的设备统一标 failed（覆盖竞态遗漏）
    for (const d of latest.devices) {
      if (d.status === 'running' || d.status === 'pending') {
        d.status = 'failed'
        d.error = d.error || '运行结束但仍未完成任务'
        d.finishedAt = d.finishedAt || Date.now()
      }
    }
    // 整体状态按批次收尾结果汇总：部分窗口失败不再把整次运行标成 failed；
    // 只有全部窗口都失败时才 failed。失败仍保留在 devices[].status/error 与失败计数里。
    const failedCount = latest.devices.filter(d => d.status === 'failed').length
    const allFailed = failedCount === latest.devices.length
    latest.status = allFailed ? 'failed' : 'done'
    latest.finishedAt = Date.now()
    latest.error = failedCount ? `${failedCount} 个窗口失败` : undefined
    clearFinishSignals(run.id)
    saveRun(latest)
  })

  return run
}

export function queueStats() {
  return { pending: queue.pending, size: queue.size, concurrency: queue.concurrency }
}
