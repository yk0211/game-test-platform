import { parse as parseYaml } from 'yaml'
import type { TestCase } from '#shared/types'
import { requireUser } from '../../utils/auth'

const DEFAULT_YAML = `name: 冒烟用例
timeout: 240s
steps:
  # 阶段一：H5 主页面（lobby），等 DOM 就绪
  - waitReady: { mode: dom }
  # 阶段二：点击游戏入口进入（selector 按实际页面调整；如游戏在 iframe 用 frame 指定）
  # - clickSelector: { selector: "text=开始游戏", timeout: 30s }
  # 阶段三：进入后若是 Cocos 游戏，等引擎就绪（自动遍历 iframe）
  # - waitReady: { mode: cocos, timeout: 180s }
  # 截图/录屏改为在设备墙手动点击，不再由 DSL 自动截图
  - wait: 1500ms
  - collectPerf: { duration: 10s }
  # 人工接管：运行在此暂停，操作完游戏后在设备墙点「结束」继续（时间由你掌控，无超时）
  - manual: 请操作游戏，完成后点「结束」
`

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const body = await readBody<Partial<TestCase>>(event)
  if (!body.gameId || !body.name) throw createError({ statusCode: 400, statusMessage: 'gameId 和 name 必填' })
  if (!getGamesForUser(user.id).some(g => g.id === body.gameId)) {
    throw createError({ statusCode: 404, statusMessage: '游戏不存在' })
  }

  const yaml = body.yaml || DEFAULT_YAML
  try {
    parseYaml(yaml) // 校验 YAML 语法
  } catch (err: any) {
    throw createError({ statusCode: 400, statusMessage: `YAML 语法错误：${err.message}` })
  }

  const testCase: TestCase = {
    id: newId('case'),
    ownerId: user.id,
    gameId: body.gameId,
    name: body.name,
    yaml,
    createdAt: Date.now(),
  }
  const cases = getCasesAll()
  cases.push(testCase)
  saveCases(cases)
  return testCase
})
