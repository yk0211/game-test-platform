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
    <h1>{{ game.name }}</h1>
    <p class="muted">{{ game.url }}</p>

    <div class="card">
      <div class="row" style="justify-content: space-between">
        <h2 style="margin:0">游戏配置</h2>
        <button class="ghost" @click="editing = !editing">{{ editing ? '取消' : '编辑' }}</button>
      </div>
      <template v-if="editing">
        <label>名称</label><input v-model="form.name" />
        <label style="margin-top:8px">URL</label><input v-model="form.url" />
        <label style="margin-top:8px">引擎</label>
        <select v-model="form.engine">
          <option value="cocos3">Cocos 3.x</option>
          <option value="cocos2">Cocos 2.x</option>
          <option value="other">其他（H5 / Next.js / 普通网页）</option>
        </select>
        <label style="margin-top:8px">就绪条件（可选，JS 表达式）</label>
        <input v-model="form.readyCondition" placeholder='如 document.querySelector(".lobby") !== null' />
        <p class="muted" style="font-size:12px;margin-top:4px">
          留空时：cocos 引擎用 __GAME_TEST__.ready()，"其他"引擎用 DOM 就绪检测。
          填了表达式则优先用它判定页面就绪（返回 truthy 即通过）。
        </p>
        <button style="margin-top:12px" @click="saveGame">保存</button>
      </template>
      <template v-else>
        <p class="muted">引擎：{{ game.engine }} · 就绪条件：{{ game.readyCondition || '默认 __GAME_TEST__.ready()' }}</p>
      </template>
    </div>

    <div class="card">
      <h2>用例（YAML DSL）</h2>
      <p v-if="toast" class="muted" style="color:var(--fail)">{{ toast }}</p>
      <div class="row">
        <input v-model="newCaseName" placeholder="新用例名称" style="flex:1" />
        <button @click="createCase">新建用例</button>
      </div>
      <div class="case-list">
        <div v-for="c in cases" :key="c.id" class="case-item">
          <div class="row" style="justify-content: space-between">
            <strong>{{ c.name }}</strong>
            <button class="ghost" @click="editCase(c)">编辑 DSL</button>
          </div>
          <div v-if="editingCase?.id === c.id" style="margin-top:10px">
            <textarea v-model="caseYaml" />
            <button style="margin-top:8px" @click="saveCase">保存为新版</button>
          </div>
        </div>
      </div>
    </div>

    <div class="row" style="margin-top:16px">
      <NuxtLink to="/">← 返回发起运行</NuxtLink>
      <NuxtLink to="/games/manage">游戏管理</NuxtLink>
      <button class="ghost danger" style="margin-left:auto" @click="deleteGame">删除该游戏</button>
    </div>
  </div>
</template>

<style scoped>
.case-list { margin-top: 12px; }
.case-item { padding: 12px 0; border-bottom: 1px solid var(--border); }
button.danger { color: var(--fail); }
</style>
