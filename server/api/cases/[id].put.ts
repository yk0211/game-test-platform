import { parse as parseYaml } from 'yaml'
import type { TestCase } from '#shared/types'
import { requireAdmin } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少 id' })
  const body = await readBody<Partial<TestCase>>(event)
  const cases = getCases()
  const idx = cases.findIndex(c => c.id === id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '用例不存在' })

  if (body.yaml !== undefined) {
    try {
      parseYaml(body.yaml)
    } catch (err: any) {
      throw createError({ statusCode: 400, statusMessage: `YAML 语法错误：${err.message}` })
    }
  }
  cases[idx] = { ...cases[idx], ...body, id } as TestCase
  saveCases(cases)
  return cases[idx]
})
