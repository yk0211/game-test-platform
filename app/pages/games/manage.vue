<script setup lang="ts">
import type { Game, TestCase } from '#shared/types'

const { data: games, refresh: refreshGames } = await useFetch<Game[]>('/api/games')
const { data: allCases } = await useFetch<TestCase[]>('/api/cases')

const newGame = reactive({ name: '', url: '', engine: 'cocos3', readyCondition: '' })
const toast = ref('')
const adding = ref(false)
const deletingId = ref('')

const caseCount = (gameId: string) => (allCases.value || []).filter(c => c.gameId === gameId).length

async function addGame() {
  if (!newGame.name || !newGame.url) {
    toast.value = '名称和 URL 必填'
    return
  }
  adding.value = true
  toast.value = ''
  try {
    await $fetch('/api/games', { method: 'POST', body: { ...newGame } })
    Object.assign(newGame, { name: '', url: '', engine: 'cocos3', readyCondition: '' })
    await refreshGames()
  } catch (err: any) {
    toast.value = err.data?.statusMessage || err.message
  } finally {
    adding.value = false
  }
}

async function deleteGame(g: Game) {
  if (!confirm(`删除游戏「${g.name}」？该游戏的用例和运行记录会一并删除，此操作不可恢复。`)) return
  deletingId.value = g.id
  toast.value = ''
  try {
    await $fetch(`/api/games/${g.id}`, { method: 'DELETE' })
    await refreshGames()
  } catch (err: any) {
    toast.value = err.data?.statusMessage || err.message
  } finally {
    deletingId.value = ''
  }
}
</script>

<template>
  <div>
    <h1>游戏管理</h1>
    <p class="muted">添加新游戏，或删除已有游戏及其用例、运行记录。</p>
    <p v-if="toast" class="muted" style="color:var(--fail)">{{ toast }}</p>

    <div class="card">
      <h2>新增游戏</h2>
      <div class="form-grid">
        <div>
          <label>名称</label>
          <input v-model="newGame.name" placeholder="如 我的休闲游戏" />
        </div>
        <div>
          <label>URL</label>
          <input v-model="newGame.url" placeholder="https://..." />
        </div>
        <div>
          <label>引擎</label>
          <select v-model="newGame.engine">
            <option value="cocos3">Cocos 3.x</option>
            <option value="cocos2">Cocos 2.x</option>
            <option value="other">其他（H5 / Next.js / 普通网页）</option>
          </select>
        </div>
        <div>
          <label>就绪条件（可选，JS 表达式）</label>
          <input v-model="newGame.readyCondition" placeholder='如 document.querySelector(".lobby") !== null' />
        </div>
      </div>
      <p class="muted" style="font-size:12px;margin-top:4px">
        引擎务必按实际选择：Cocos 引擎用 __GAME_TEST__.ready()，"其他"用 DOM 就绪检测；填了就绪表达式则优先用它。
      </p>
      <button style="margin-top:12px" :disabled="adding" @click="addGame">{{ adding ? '添加中…' : '添加游戏' }}</button>
    </div>

    <div class="card">
      <h2>游戏列表（{{ games?.length || 0 }}）</h2>
      <table>
        <thead>
          <tr><th>名称</th><th>引擎</th><th>用例数</th><th>URL</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="g in games" :key="g.id">
            <td><strong>{{ g.name }}</strong></td>
            <td><span class="badge">{{ g.engine }}</span></td>
            <td>{{ caseCount(g.id) }}</td>
            <td class="muted url-cell">{{ g.url }}</td>
            <td>
              <div class="row" style="gap:6px">
                <NuxtLink class="ghost link-btn" :to="`/games/${g.id}`">用例</NuxtLink>
                <button class="ghost danger" :disabled="deletingId === g.id" @click="deleteGame(g)">
                  {{ deletingId === g.id ? '删除中…' : '删除' }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="!games?.length">
            <td colspan="5" class="muted">暂无游戏，请在上方添加。</td>
          </tr>
        </tbody>
      </table>
    </div>

    <NuxtLink to="/">← 返回发起运行</NuxtLink>
  </div>
</template>

<style scoped>
.form-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
@media (max-width: 900px) { .form-grid { grid-template-columns: 1fr; } }
.url-cell { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link-btn { display: inline-block; }
button.danger { color: var(--fail); }
</style>
