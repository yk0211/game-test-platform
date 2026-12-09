<script setup lang="ts">
import { MAX_INSTANCES_PER_RUN, type Game, type DeviceProfile, type TestCase, type CreateRunInput, type DeviceCategory } from '#shared/types'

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
/** 每个设备画像开几个独立窗口：默认 1，范围 1–6，单次总实例数上限 6 */
const instances = ref(1)
const submitting = ref(false)
const toast = ref('')
const totalInstances = computed(() => selectedDeviceIds.value.length * instances.value)
const overLimit = computed(() => totalInstances.value > MAX_INSTANCES_PER_RUN)
const selectedGameName = computed(() => games.value?.find(g => g.id === selectedGameId.value)?.name || '未选择')
const selectedCaseName = computed(() => casesForGame.value.find(c => c.id === selectedCaseId.value)?.name || '未选择')
const previewWindows = computed(() => Array.from({ length: Math.min(Math.max(totalInstances.value, 0), 10) }, (_, i) => i))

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
  if (!Number.isInteger(instances.value) || instances.value < 1 || instances.value > MAX_INSTANCES_PER_RUN) {
    toast.value = `每设备窗口数需在 1–${MAX_INSTANCES_PER_RUN} 之间`
    return
  }
  if (overLimit.value) {
    toast.value = `单次最多创建 ${MAX_INSTANCES_PER_RUN} 个实例，当前 ${selectedDeviceIds.value.length} 台 × ${instances.value} 窗口 = ${totalInstances.value}`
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
    <section class="hero" data-enter>
      <div class="grid">
        <div class="hero-text">
          <div class="page-kicker">多设备并行测试</div>
          <h1>一次配置，6 台设备同时跑</h1>
          <p class="lead">选择游戏、用例和设备，启动相互独立的浏览器窗口。画面实时回传，随时点击接管。</p>
          <div class="row">
            <a href="#config" class="btn btn--secondary">配置运行</a>
            <NuxtLink to="/runs" class="btn btn--secondary">查看运行历史</NuxtLink>
          </div>
        </div>

      </div>
    </section>

    <section id="config" class="stack">
      <div class="section-head">
        <h2>运行配置</h2>
      </div>

      <p v-if="toast" class="notice" role="alert">{{ toast }}</p>

      <div class="step-grid">
        <div class="card card--rail">
          <div class="card__head"><h2>1 · 游戏</h2></div>
          <div class="field">
            <label for="game-select">游戏与引擎</label>
            <select id="game-select" v-model="selectedGameId">
              <option v-for="g in games" :key="g.id" :value="g.id">{{ g.name }} ({{ g.engine }})</option>
            </select>
          </div>
          <div class="row" style="margin-top:16px">
            <NuxtLink to="/games/manage" class="btn btn--secondary btn--sm">管理游戏</NuxtLink>
            <NuxtLink :to="`/games/${selectedGameId}`" class="btn btn--secondary btn--sm" :class="{ disabled: !selectedGameId }">编辑用例</NuxtLink>
          </div>
          <p v-if="!games?.length" class="hint" style="margin-top:12px">暂无游戏，请先添加。</p>
        </div>

        <div class="card card--rail">
          <div class="card__head"><h2>2 · 用例</h2></div>
          <div class="field">
            <label for="case-select">YAML 用例</label>
            <select id="case-select" v-model="selectedCaseId" :disabled="!selectedGameId">
              <option v-for="c in casesForGame" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </div>
          <div class="row" style="margin-top:16px">
            <button class="btn btn--secondary btn--sm" :disabled="!selectedGameId" @click="addCase">新建用例</button>
            <button class="btn btn--secondary btn--sm" :disabled="!selectedCaseId" @click="selectedCaseId && deleteCase(selectedCaseId)">删除用例</button>
          </div>
        </div>

        <div class="card card--rail card--device" :class="{ 'card--raised': deviceDropdownOpen }">
          <div class="card__head">
            <h2>3 · 设备</h2>
            <button class="btn btn--secondary btn--sm" :disabled="!selectedDeviceIds.length" @click="clearSelectedDevices">清空</button>
          </div>
          <div ref="deviceBox" class="device-picker">
            <label for="device-search" class="picker-label">搜索设备型号</label>
            <div class="device-input" @click="focusDeviceInput">
              <span v-for="d in selectedDevices" :key="d.id" class="device-tag">
                {{ d.name }}
                <button type="button" class="tag-x" @click.stop="toggleDevice(d.id)" aria-label="移除设备">×</button>
              </span>
              <input
                id="device-search"
                ref="deviceInput"
                v-model="deviceQuery"
                class="device-search"
                :placeholder="selectedDevices.length ? '继续搜索设备…' : '搜索型号，如 iPhone 15 / iPad / Pixel'"
                autocomplete="off"
                @focus="deviceDropdownOpen = true"
                @keydown.backspace="onDeviceBackspace"
              />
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
          <p class="hint" style="margin-top:12px">已选 {{ selectedDeviceIds.length }} / 10 台，支持手机与平板。</p>
        </div>
      </div>

      <div class="card card--rail">
        <div class="card__head">
          <h2>4 · 独立窗口</h2>
        </div>
        <div class="row" style="align-items: flex-end">
          <div class="field" style="max-width: 100px">
            <label for="inst">每设备窗口数</label>
            <input id="inst" v-model.number="instances" type="number" min="1" :max="MAX_INSTANCES_PER_RUN" />
          </div>
          <span class="hint" :class="{ 'hint--error': overLimit }" style="padding-bottom: 12px">
            {{ overLimit
              ? `当前共 ${totalInstances} 个实例，超过单次上限 ${MAX_INSTANCES_PER_RUN}，请减少设备数或每设备窗口数`
              : `每台设备 1–${MAX_INSTANCES_PER_RUN} 个窗口，单次总实例数上限 ${MAX_INSTANCES_PER_RUN}；累计活跃实例上限 ${MAX_INSTANCES_PER_RUN}` }}
          </span>
        </div>
        <div class="card__foot">
          <button class="btn btn--primary btn--block" :disabled="submitting" @click="startRun">
            {{ submitting ? '提交中…' : '启动运行' }}
          </button>
        </div>
      </div>

      <div class="section-head">
        <h2>配置预览</h2>
        <span class="muted mono">run.config / preview</span>
      </div>
      <!-- 实时反映当前选择的运行预览：放在页面底部，不把首屏配置往下推 -->
      <div class="preview" role="img" aria-label="当前运行的配置预览">
        <div class="preview__bar">
          <span class="dot live" />
          <span class="dot" />
          <span class="dot" />
          <span class="preview__title">run.config / preview</span>
        </div>
        <div class="preview__body">
          <div class="preview__row"><span>游戏</span><span>{{ selectedGameName }}</span></div>
          <div class="preview__row"><span>用例</span><span>{{ selectedCaseName }}</span></div>
          <div class="preview__row"><span>窗口</span><span>{{ totalInstances }} / 10</span></div>
          <div>
            <div class="preview__row"><span>设备</span><span>{{ selectedDeviceIds.length }} 台</span></div>
            <div class="preview__chips" style="margin-top:12px">
              <span v-for="d in selectedDevices" :key="d.id" class="device-tag">{{ d.name }}</span>
              <span v-if="!selectedDevices.length" class="muted">尚未选择设备</span>
            </div>
          </div>
          <div class="preview__grid">
            <div v-for="i in previewWindows" :key="i" class="preview__win" :class="{ live: i < totalInstances }">
              #{{ i }}
            </div>
            <div v-if="!previewWindows.length" class="muted" style="grid-column:1/-1;text-align:center;padding:28px 0">
              选择设备后显示独立窗口
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
