import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { createRequire } from 'node:module'
// typescript 是 CJS 包：用 createRequire 运行时加载，避免被 Nitro 打进 ESM chunk 后
// 因 __filename 未定义导致整个服务端模块崩溃（表现为所有 API 500）。
const require = createRequire(import.meta.url)
import type { BusinessAction, BusinessActionParam, BusinessActionView } from '#shared/types'

/**
 * 通用业务动作（外置 YAML，全局共享，不绑定游戏）。
 *
 * 配置来源优先级：
 *   1. <dataDir>/business-actions/*.yaml —— 运行时挂载卷，可直接改、热加载（生产推荐）
 *   2. <项目根>/config/business-actions/  —— 镜像内置通用动作（如 login）
 *
 * 业务动作与具体游戏无关：登录等通用逻辑内置，特殊业务由使用方在 data 目录补充。
 * 平台只加载约定格式的 YAML，在页面上下文执行其 script。
 * 安全约定：script 只在服务端加载，前端 API 只返回元数据（id/label/params/...）。
 */
const g = globalThis as typeof globalThis & {
  __businessActionsCache?: { sig: string; actions: BusinessAction[] }
}

/** 配置目录：内置优先加载，data 目录同名 id 覆盖内置 */
function actionDirs(): string[] {
  const dataDir = String((useRuntimeConfig() as any).dataDir || '')
  const dirs = [resolve(process.cwd(), 'config/business-actions')]
  if (dataDir) dirs.push(resolve(dataDir, 'business-actions'))
  return dirs
}

/** 所有目录的文件签名：YAML 与被引用的 JS 的 mtime 都纳入，改任一个都会热加载 */
function signature(dirs: string[]): string {
  return dirs.map(dir => {
    try {
      return readdirSync(dir)
        .filter(f => /\.ya?ml$/i.test(f) || /\.(js|ts)$/i.test(f))
        .sort()
        .map(f => `${f}:${statSync(resolve(dir, f)).mtimeMs}`)
        .join('|')
    } catch {
      return ''
    }
  }).join('#')
}

function normalizeParams(raw: any): BusinessActionParam[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: BusinessActionParam[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const name = typeof item === 'string' ? item : item?.name
    if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || seen.has(name)) continue
    seen.add(name)
    const p: BusinessActionParam = { name }
    if (typeof item === 'object' && item) {
      if (typeof item.label === 'string') p.label = item.label
      if (item.required === true) p.required = true
      if (typeof item.default === 'string' || typeof item.default === 'number' || typeof item.default === 'boolean') {
        p.default = item.default
      }
    }
    out.push(p)
  }
  return out.length ? out : undefined
}

/** 校验并规范化单个动作；坏文件跳过，不让整目录失效。script 支持内联或 scriptFile 引用同级 js */
function normalize(raw: any, file: string, dir: string): BusinessAction | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' && raw.id ? raw.id : basename(file).replace(/\.ya?ml$/i, '')
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null

  let script = ''
  if (typeof raw.script === 'string' && raw.script.trim()) {
    script = raw.script
  } else if (typeof raw.scriptFile === 'string' && raw.scriptFile.trim()) {
    // 只允许安全文件名（.js / .ts），防止 ../ 路径穿越到业务动作目录之外
    const jsName = raw.scriptFile.trim()
    if (!/^[A-Za-z0-9_.-]+\.(js|ts)$/i.test(jsName) || jsName.includes('..')) return null
    try {
      const source = readFileSync(resolve(dir, jsName), 'utf8')
      if (/\.ts$/i.test(jsName)) {
        // TS 脚本用 typescript 转译成 JS（去类型注解），再交给浏览器 new Function 执行。
        // transpileModule 只擦除类型，保持「函数体」形态。
        const ts = require('typescript') as typeof import('typescript')
        script = ts.transpileModule(source, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
        }).outputText.trim()
      } else {
        script = source
      }
    } catch (err: any) {
      console.error(`[business-actions] 读取 scriptFile 失败 ${dir}/${jsName}: ${err?.message || err}`)
      return null
    }
  }
  if (!script.trim()) return null

  const timeout = Number(raw.timeoutMs)
  const retries = Number(raw.retries)
  return {
    id,
    label: typeof raw.label === 'string' && raw.label ? raw.label : id,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    params: normalizeParams(raw.params),
    frame: typeof raw.frame === 'string' && raw.frame ? raw.frame : undefined,
    script,
    timeoutMs: Number.isFinite(timeout) && timeout >= 1000 ? Math.min(timeout, 300_000) : 30_000,
    retries: Number.isFinite(retries) ? Math.max(0, Math.min(Math.floor(retries), 3)) : 0,
    successOnNavigation: raw.successOnNavigation === true,
  }
}

/** 读取全部通用动作（带 mtime 热加载） */
export function getBusinessActions(): BusinessAction[] {
  const dirs = actionDirs()
  const sig = signature(dirs)
  const cache = g.__businessActionsCache
  if (cache && cache.sig === sig) return cache.actions

  const byId = new Map<string, BusinessAction>()
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    let files: string[] = []
    try { files = readdirSync(dir).filter(f => /\.ya?ml$/i.test(f)).sort() } catch { continue }
    for (const file of files) {
      try {
        const doc = parseYaml(readFileSync(resolve(dir, file), 'utf8'))
        const action = normalize(doc, file, dir)
        if (!action) continue
        byId.set(action.id, action) // data 目录后加载 → 同名覆盖内置
      } catch (err: any) {
        console.error(`[business-actions] 跳过坏配置 ${dir}/${file}: ${err?.message || err}`)
      }
    }
  }
  const actions = [...byId.values()]
  g.__businessActionsCache = { sig, actions }
  return actions
}

/** 按 id 查动作；script 只返回给服务端 runner */
export function findBusinessAction(id: string): BusinessAction | undefined {
  return getBusinessActions().find(a => a.id === id)
}

/** 前端可见的元数据，绝不泄漏 script */
export function listBusinessActions(): BusinessActionView[] {
  return getBusinessActions().map(({ id, label, description, params, frame }) => ({
    id, label, description, params, frame,
  }))
}
