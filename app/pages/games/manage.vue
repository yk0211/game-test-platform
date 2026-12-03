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
    <div class="page-head">
      <div>
        <div class="page-kicker">共享配置</div>
        <h1>游戏管理</h1>
        <p>添加游戏与引擎配置；删除会同时移除该游戏的用例和运行记录。</p>
      </div>
      <NuxtLink to="/" class="btn btn--secondary btn--sm">返回发起运行</NuxtLink>
    </div>

    <p v-if="toast" class="notice" role="alert">{{ toast }}</p>

    <div class="card card--rail">
      <div class="card__head"><h2>新增游戏</h2></div>
      <div class="form-grid">
        <div class="field">
          <label for="g-name">名称</label>
          <input id="g-name" v-model="newGame.name" placeholder="如 我的休闲游戏" />
        </div>
        <div class="field">
          <label for="g-url">URL</label>
          <input id="g-url" v-model="newGame.url" placeholder="https://..." />
        </div>
        <div class="field">
          <label for="g-engine">引擎</label>
          <select id="g-engine" v-model="newGame.engine">
            <option value="cocos3">Cocos 3.x</option>
            <option value="cocos2">Cocos 2.x</option>
            <option value="other">其他（H5 / Next.js / 普通网页）</option>
          </select>
        </div>
        <div class="field">
          <label for="g-ready">就绪条件（可选，JS 表达式）</label>
          <input id="g-ready" v-model="newGame.readyCondition" placeholder='如 document.querySelector(".lobby") !== null' />
        </div>
      </div>
      <p class="hint" style="margin-top:12px">
        Cocos 引擎用 __GAME_TEST__.ready()，其他引擎用 DOM 就绪检测；填了就绪表达式则优先使用它。
      </p>
      <div class="card__foot">
        <button class="btn btn--primary" :disabled="adding" @click="addGame">{{ adding ? '添加中…' : '添加游戏' }}</button>
      </div>
    </div>

    <div class="card">
      <div class="card__head"><h2>游戏列表</h2><span class="muted mono">{{ games?.length || 0 }}</span></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>名称</th><th>引擎</th><th>用例</th><th>URL</th><th>操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="g in games" :key="g.id">
              <td><strong>{{ g.name }}</strong></td>
              <td><span class="badge">{{ g.engine }}</span></td>
              <td class="num">{{ caseCount(g.id) }}</td>
              <td class="muted url-cell">{{ g.url }}</td>
              <td>
                <div class="row" style="gap:8px">
                  <NuxtLink class="link-btn" :to="`/games/${g.id}`">用例</NuxtLink>
                  <button class="btn btn--secondary btn--sm" :disabled="deletingId === g.id" @click="deleteGame(g)">
                    {{ deletingId === g.id ? '删除中…' : '删除' }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="!games?.length"><td colspan="5" class="empty">暂无游戏，请在上方添加。</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
