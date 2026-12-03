<script setup lang="ts">
import type { Game, DeviceProfile, TestCase, CreateRunInput, DeviceCategory } from '#shared/types'

const { data: games, refresh: refreshGames } = await useFetch<Game[]>('/api/games')
const { data: devices } = await useFetch<DeviceProfile[]>('/api/devices')
const { data: allCases, refresh: refreshCases } = await useFetch<TestCase[]>('/api/cases')

// 按创建时间逆序：最新新建的用例排在最上面
const casesForGame = computed(() => (allCases.value || [])
  .filter(c => c.gameId === selectedGameId.value)
  .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)))

const selectedGameId = ref('')
const selectedCaseId = ref('')
const selectedDeviceIds = ref<string[]>([])
/** 每个设备画像开几个独立窗口：默认 4，范围 1–10，总窗口数上限 10 */
const instances = ref(4)
const submitting = ref(false)
const toast = ref('')

const totalInstances = computed(() => selectedDeviceIds.value.length * instances.value)
const overLimit = computed(() => totalInstances.value > 10)

// 设备搜索 + 下拉多选
const deviceQuery = ref('')
const deviceDropdownOpen = ref(false)

/**
 * iPhone 排序权重：数字代数越大越新，排越前；同代按 Pro Max > Pro > 标准/Plus > Air > e > mini。
 * iPhone Air 归入 17 代；iPhone SE 排在 13 mini 之前（与真实发布时间一致）。
 * 非 iPhone 返回 Infinity，保持其原有相对顺序、排在 iPhone 之后。
 */
function iphoneRank(name: string): number {
  if (!/^iphone/i.test(name)) return Number.POSITIVE_INFINITY
  const m = name.match(/^iphone\s+(\d+)/i)
  let gen: number
  let variant: string
  if (m) {
    gen = Number(m[1])
    variant = name.slice(m[0].length).trim().toLowerCase()
  } else if (/^iphone air/i.test(name)) {
    gen = 17
    variant = 'air'
  } else if (/^iphone se/i.test(name)) {
    gen = 13
    variant = 'pro'
  } else {
    gen = 0
    variant = ''
  }
  const vr = variant.includes('pro max') ? 0
    : variant.startsWith('pro') ? 1
      : variant === 'plus' || variant === '' ? 2
        : variant === 'air' ? 3
          : variant === 'e' ? 4
            : variant.includes('mini') ? 5 : 3
  return (100 - gen) * 10 + vr
}

const filteredDevices = computed(() => {
  const q = deviceQuery.value.trim().toLowerCase()
  return (devices.value || [])
    .filter(d => !q || d.name.toLowerCase().includes(q))
    .slice()
    .sort((a, b) => {
      const ra = iphoneRank(a.name)
      const rb = iphoneRank(b.name)
      return ra === rb ? 0 : ra - rb
    })
})
const deviceGroups = computed(() => {
  const groups: Array<{ key: DeviceCategory | 'other'; label: string; items: DeviceProfile[] }> = [
    { key: 'phone', label: '手机', items: [] },
    { key: 'pad', label: '平板', items: [] },
    { key: 'other', label: '其他', items: [] },
  ]
  for (const d of filteredDevices.value) {
    const g = groups.find(x => x.key === (d.category || 'other'))
    if (g) g.items.push(d)
  }
  return groups.filter(g => g.items.length)
})
const selectedDevices = computed(() => (devices.value || []).filter(d => selectedDeviceIds.value.includes(d.id)))

watch(games, (g) => {
  const first = g?.[0]
  if (first && !selectedGameId.value) selectedGameId.value = first.id
}, { immediate: true })
watch(casesForGame, (c) => {
  const first = c[0]
  if (first && !c.find(x => x.id === selectedCaseId.value)) selectedCaseId.value = first.id
}, { immediate: true })

async function addCase() {
  if (!selectedGameId.value) return
  const created = await $fetch<TestCase>('/api/cases', {
    method: 'POST',
    body: { gameId: selectedGameId.value, name: `用例 ${Date.now()}` },
  })
  await refreshCases()
  // 新建后排在最上面并自动选中它
  selectedCaseId.value = created.id
}

async function deleteCase(id: string) {
  if (!confirm('删除该用例？')) return
  await $fetch(`/api/cases/${id}`, { method: 'DELETE' })
  if (selectedCaseId.value === id) selectedCaseId.value = ''
  await refreshCases()
}

async function startRun() {
  if (!selectedGameId.value || !selectedCaseId.value || !selectedDeviceIds.value.length) {
    toast.value = '请选择游戏、用例和至少一台设备'
    return
  }
  if (!Number.isInteger(instances.value) || instances.value < 1 || instances.value > 10) {
    toast.value = '每设备窗口数需在 1–10 之间'
    return
  }
  if (overLimit.value) {
    toast.value = `总窗口数 ${totalInstances.value} 超过上限 10（${selectedDeviceIds.value.length} 台 × ${instances.value} 窗口）`
    return
  }
  submitting.value = true
  toast.value = ''
  try {
    const input: CreateRunInput = {
      gameId: selectedGameId.value,
      caseId: selectedCaseId.value,
      deviceIds: selectedDeviceIds.value,
      instances: instances.value,
    }
    const run = await $fetch<{ id: string }>('/api/runs', { method: 'POST', body: input })
    await navigateTo(`/runs/${run.id}`)
  } catch (err: any) {
    toast.value = err.data?.statusMessage || err.message
  } finally {
    submitting.value = false
  }
}

function toggleDevice(id: string) {
  const i = selectedDeviceIds.value.indexOf(id)
  if (i >= 0) selectedDeviceIds.value.splice(i, 1)
  else if (selectedDeviceIds.value.length < 10) selectedDeviceIds.value.push(id)
}

function clearSelectedDevices() {
  selectedDeviceIds.value = []
}

// 输入框内标签交互
const deviceInput = ref<HTMLInputElement | null>(null)
function focusDeviceInput() {
  deviceInput.value?.focus()
  deviceDropdownOpen.value = true
}
function onDeviceBackspace() {
  if (deviceQuery.value || !selectedDeviceIds.value.length) return
  selectedDeviceIds.value.pop()
}

// 点击下拉外部时关闭
const deviceBox = ref<HTMLElement | null>(null)
function onDocClick(e: MouseEvent) {
  if (deviceBox.value && !deviceBox.value.contains(e.target as Node)) deviceDropdownOpen.value = false
}
onMounted(() => document.addEventListener('click', onDocClick))
onUnmounted(() => document.removeEventListener('click', onDocClick))
</script>

<template>
  <div>
    <h1>发起一次运行</h1>
    <p class="muted">选择游戏、用例和设备，每台可开多个独立窗口（总窗口数上限 10），同时执行同一脚本用例。</p>
    <p v-if="toast" class="muted" style="color:var(--fail)">{{ toast }}</p>

    <div class="card">
      <h2>1. 选择游戏</h2>
      <div class="row">
        <select v-model="selectedGameId" style="flex:1">
          <option v-for="g in games" :key="g.id" :value="g.id">{{ g.name }} ({{ g.engine }})</option>
        </select>
        <button class="ghost" @click="navigateTo('/games/manage')">管理游戏</button>
        <button class="ghost" @click="navigateTo(`/games/${selectedGameId}`)" :disabled="!selectedGameId">用例</button>
      </div>
      <p v-if="!games?.length" class="muted" style="margin-top:8px">暂无游戏，请点「管理游戏」添加。</p>
    </div>

    <div class="card">
      <h2>2. 选择用例</h2>
      <div class="row">
        <select v-model="selectedCaseId" style="flex:1" :disabled="!selectedGameId">
          <option v-for="c in casesForGame" :key="c.id" :value="c.id">{{ c.name }}</option>
        </select>
        <button class="ghost" @click="addCase" :disabled="!selectedGameId">新建</button>
        <button class="ghost" @click="selectedCaseId && deleteCase(selectedCaseId)" :disabled="!selectedCaseId">删除</button>
      </div>
    </div>

    <div class="card">
      <h2>3. 选择设备（{{ selectedDeviceIds.length }}/10）</h2>
      <div ref="deviceBox" class="device-picker">
        <div class="row" style="gap:8px">
          <div class="device-input" @click="focusDeviceInput">
            <span v-for="d in selectedDevices" :key="d.id" class="device-tag">
              {{ d.name }}
              <button type="button" class="tag-x" @click.stop="toggleDevice(d.id)" aria-label="移除设备">×</button>
            </span>
            <input
              ref="deviceInput"
              v-model="deviceQuery"
              @focus="deviceDropdownOpen = true"
              @keydown.backspace="onDeviceBackspace"
              class="device-search"
              :placeholder="selectedDevices.length ? '继续搜索设备…' : '搜索设备型号，如 iPhone 15 / iPad / Pixel'"
            />
          </div>
          <button class="ghost" @click="clearSelectedDevices" :disabled="!selectedDeviceIds.length">清空</button>
        </div>

        <div v-if="deviceDropdownOpen" class="device-menu">
          <div v-if="!deviceGroups.length" class="device-empty">无匹配设备</div>
          <div v-for="grp in deviceGroups" :key="grp.key" class="device-group">
            <div class="device-group-title">{{ grp.label }}</div>
            <button
              v-for="d in grp.items"
              :key="d.id"
              type="button"
              class="device-option"
              :class="{ active: selectedDeviceIds.includes(d.id) }"
              @click="toggleDevice(d.id)"
            >
              <span class="opt-check">{{ selectedDeviceIds.includes(d.id) ? '✓' : '' }}</span>
              <span class="opt-name">{{ d.name }}</span>
              <span class="opt-size">{{ d.descriptor.viewport.width }}×{{ d.descriptor.viewport.height }}</span>
            </button>
          </div>
        </div>
      </div>

      <p class="muted" style="margin-top:8px">在输入框中搜索并选择设备，已选设备会显示在输入框内（支持手机 / 平板）。</p>

      <div class="row" style="gap:8px; align-items:center; margin-top:12px">
        <label for="inst">每设备窗口数</label>
        <input id="inst" v-model.number="instances" type="number" min="1" max="10" style="width:76px" />
        <span class="muted" :style="overLimit ? 'color:var(--fail)' : ''">
          {{ selectedDeviceIds.length }} 台 × {{ instances }} 窗口 = {{ totalInstances }} 个独立窗口（上限 10）
        </span>
      </div>
      <p class="muted" style="margin-top:6px">每个窗口都是独立的浏览器会话（独立进程 / Cookie / 存储），互不干扰。</p>
    </div>

    <button :disabled="submitting" @click="startRun" style="width:100%">
      {{ submitting ? '提交中…' : '启动运行' }}
    </button>
  </div>
</template>

<style scoped>
.device-picker { position: relative; }
.device-input {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
  flex: 1; min-height: 38px; padding: 5px 8px;
  background: #fff; border: 1px solid var(--border); border-radius: 6px;
  cursor: text;
}
.device-input:focus-within { border-color: var(--primary); box-shadow: 0 0 0 2px rgba(37,99,235,.12); }
.device-search {
  flex: 1 1 180px; min-width: 120px; width: auto;
  border: none; padding: 2px 4px; background: transparent; outline: none;
}
.device-tag {
  display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
  background: #eef2ff; color: var(--primary); border-radius: 999px;
  padding: 3px 8px; font-size: 13px;
}
.tag-x { background: transparent; color: var(--primary); border: none; padding: 0 1px; font-size: 15px; line-height: 1; }
.device-menu {
  position: absolute; z-index: 20; top: calc(100% + 4px); left: 0; right: 0;
  max-height: 320px; overflow-y: auto;
  background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0,0,0,.12); padding: 6px;
}
.device-group-title {
  font-size: 12px; color: var(--muted); padding: 6px 8px 4px; font-weight: 600;
}
.device-option {
  display: flex; align-items: center; gap: 10px; width: 100%;
  background: transparent; color: var(--text); border: none; border-radius: 6px;
  padding: 7px 8px; text-align: left; font-size: 14px;
}
.device-option:hover { background: #f3f4f6; }
.device-option.active { background: #eef2ff; }
.opt-check { width: 16px; color: var(--primary); font-weight: 700; }
.opt-name { flex: 1; }
.opt-size { color: var(--muted); font-size: 12px; }
.device-empty { padding: 12px; color: var(--muted); font-size: 13px; }
</style>
