<script setup lang="ts">
import type { Game, TestCase } from '#shared/types'

const route = useRoute()
const id = computed(() => String(route.params.id))
const { data: game, refresh: refreshGame } = await useFetch<Game>(`/api/games/${id.value}`)
const { data: cases, refresh: refreshCases } = await useFetch<TestCase[]>(`/api/cases?gameId=${id.value}`)

const editing = ref(false)
const form = reactive({ name: '', url: '', engine: 'cocos3', readyCondition: '' })
watch(game, (g) => {
  if (g) Object.assign(form, { name: g.name, url: g.url, engine: g.engine, readyCondition: g.readyCondition || '' })
}, { immediate: true })

const newCaseName = ref('')
const editingCase = ref<TestCase | null>(null)
const caseYaml = ref('')
const toast = ref('')

async function saveGame() {
  await $fetch(`/api/games/${id.value}`, { method: 'PUT', body: { ...form } })
  editing.value = false
  await refreshGame()
}

async function deleteGame() {
  if (!confirm(`删除游戏「${game.value?.name}」？其用例与运行记录会一并删除，不可恢复。`)) return
  await $fetch(`/api/games/${id.value}`, { method: 'DELETE' })
  await navigateTo('/games/manage')
}

function editCase(c: TestCase) {
  editingCase.value = c
  caseYaml.value = c.yaml
}

async function saveCase() {
  if (!editingCase.value) return
  try {
    await $fetch(`/api/cases/${editingCase.value.id}`, {
      method: 'PUT',
      body: { yaml: caseYaml.value },
    })
    editingCase.value = null
    await refreshCases()
  } catch (err: any) {
    toast.value = err.data?.statusMessage || err.message
  }
}

async function createCase() {
  if (!newCaseName.value) return
  await $fetch('/api/cases', { method: 'POST', body: { gameId: id.value, name: newCaseName.value } })
  newCaseName.value = ''
  await refreshCases()
}
</script>

<template>
  <div v-if="game">
    <div class="page-head">
      <div>
        <div class="page-kicker">游戏配置</div>
        <h1>{{ game.name }}</h1>
        <p class="mono">{{ game.url }}</p>
      </div>
      <NuxtLink to="/games/manage" class="btn btn--secondary btn--sm">游戏管理</NuxtLink>
    </div>

    <div class="card card--rail">
      <div class="card__head">
        <h2>启动设置</h2>
        <button class="btn btn--secondary btn--sm" @click="editing = !editing">{{ editing ? '取消' : '编辑' }}</button>
      </div>

      <template v-if="editing">
        <div class="form-grid">
          <div class="field"><label for="e-name">名称</label><input id="e-name" v-model="form.name" /></div>
          <div class="field"><label for="e-url">URL</label><input id="e-url" v-model="form.url" /></div>
          <div class="field">
            <label for="e-engine">引擎</label>
            <select id="e-engine" v-model="form.engine">
              <option value="cocos3">Cocos 3.x</option>
              <option value="cocos2">Cocos 2.x</option>
              <option value="other">其他（H5 / Next.js / 普通网页）</option>
            </select>
          </div>
          <div class="field">
            <label for="e-ready">就绪条件（可选，JS 表达式）</label>
            <input id="e-ready" v-model="form.readyCondition" placeholder='如 document.querySelector(".lobby") !== null' />
          </div>
        </div>
        <p class="hint" style="margin-top:12px">
          留空时 Cocos 用 __GAME_TEST__.ready()，其他引擎用 DOM 就绪检测；填了表达式则优先使用。
        </p>
        <div class="card__foot"><button class="btn btn--primary" @click="saveGame">保存配置</button></div>
      </template>

      <template v-else>
        <div class="preview__row"><span>引擎</span><span>{{ game.engine }}</span></div>
        <div class="preview__row"><span>就绪条件</span><span>{{ game.readyCondition || '默认 __GAME_TEST__.ready()' }}</span></div>
      </template>
    </div>

    <div class="card">
      <div class="card__head"><h2>用例（YAML DSL）</h2><span class="muted mono">{{ cases?.length || 0 }}</span></div>
      <p v-if="toast" class="notice" role="alert">{{ toast }}</p>
      <div class="row">
        <input v-model="newCaseName" placeholder="新用例名称" class="grow" @keyup.enter="createCase" />
        <button class="btn btn--primary" @click="createCase">新建用例</button>
      </div>

      <div class="case-list">
        <div v-for="c in cases" :key="c.id" class="case-item">
          <div class="row spread">
            <strong>{{ c.name }}</strong>
            <button class="btn btn--secondary btn--sm" @click="editCase(c)">编辑 DSL</button>
          </div>
          <div v-if="editingCase?.id === c.id" style="margin-top:12px">
            <textarea v-model="caseYaml" spellcheck="false" aria-label="用例 YAML" />
            <div class="row" style="margin-top:12px">
              <button class="btn btn--primary" @click="saveCase">保存为新版</button>
              <button class="btn btn--secondary" @click="editingCase = null">取消</button>
            </div>
          </div>
        </div>
        <p v-if="!cases?.length" class="empty">暂无用例，先在上方新建。</p>
      </div>
    </div>

    <div class="row" style="margin-top:24px">
      <NuxtLink to="/" class="btn btn--secondary btn--sm">← 返回发起运行</NuxtLink>
      <button class="btn btn--danger btn--sm" style="margin-left:auto" @click="deleteGame">删除该游戏</button>
    </div>
  </div>
</template>

<style scoped>
.case-list { margin-top: 20px; }
.case-item { padding: 16px 0; border-bottom: 1px solid var(--line); }
</style>
