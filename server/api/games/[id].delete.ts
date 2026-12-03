import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

/** 删除游戏，并级联删除其用例与运行记录（getGames 等由 Nitro 自动导入） */
import { requireAdmin } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少游戏 id' })

  const games = getGames()
  const idx = games.findIndex(g => g.id === id)
  if (idx < 0) throw createError({ statusCode: 404, statusMessage: '游戏不存在' })

  // 用例：按 gameId 过滤
  const cases = getCases()
  const remainCases = cases.filter(c => c.gameId !== id)
  if (remainCases.length !== cases.length) saveCases(remainCases)

  // 运行记录：删除该游戏的 runs/<id>.json
  try {
    const runsDir = join((process.env.DATA_DIR || join(process.cwd(), 'data')), 'runs')
    if (existsSync(runsDir)) {
      for (const f of readdirSync(runsDir).filter(f => f.endsWith('.json'))) {
        const p = join(runsDir, f)
        try {
          const run = JSON.parse(readFileSync(p, 'utf8'))
          if (run.gameId === id) unlinkSync(p)
        } catch { /* 跳过损坏文件 */ }
      }
    }
  } catch { /* 运行记录删除失败不影响主流程 */ }

  games.splice(idx, 1)
  saveGames(games)
  return { ok: true }
})
