import { parse as parseYaml } from 'yaml'
import type { TestCase } from '#shared/types'
import { requireUser } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少 id' })
  const body = await readBody<Partial<TestCase>>(event)
  const cases = getCasesAll()
  const idx = cases.findIndex(c => c.id === id && c.ownerId === user.id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '用例不存在' })

  if (body.yaml !== undefined) {
    try {
      parseYaml(body.yaml)
    } catch (err: any) {
      throw createError({ statusCode: 400, statusMessage: `YAML 语法错误：${err.message}` })
    }
  }
  // 仅允许修改 name / yaml；归属和关联游戏不可从请求体篡改
  const patch: Partial<TestCase> = {}
  if (body.name !== undefined) patch.name = body.name
  if (body.yaml !== undefined) patch.yaml = body.yaml
  cases[idx] = { ...cases[idx], ...patch } as TestCase
  saveCases(cases)
  return cases[idx]
})
