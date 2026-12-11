<script setup lang="ts">
import { MAX_INSTANCES_PER_RUN, type Game, type DeviceProfile, type CreateRunInput, type DeviceCategory, type BusinessActionView, type RunVariables, type UserPublic } from '#shared/types'

const { data: games, refresh: refreshGames } = await useFetch<Game[]>('/api/games')
const { data: devices } = await useFetch<DeviceProfile[]>('/api/devices')
// 当前用户：运行配置按账号隔离（localStorage key 带 userId）
const { data: currentUser } = await useFetch<UserPublic>('/api/auth/me')

const runConfigKey = computed(() => currentUser.value?.id
  ? `gametest:last-run-config:${currentUser.value.id}`
  : '')

const selectedGameId = ref('')
const selectedDeviceIds = ref<string[]>([])
/** 每个设备画像开几个独立窗口：默认 1，范围 1–6，单次总实例数上限 6 */
const instances = ref(1)
const submitting = ref(false)
const toast = ref('')
const totalInstances = computed(() => selectedDeviceIds.value.length * instances.value)
const overLimit = computed(() => totalInstances.value > MAX_INSTANCES_PER_RUN)
const selectedGameName = computed(() => games.value?.find(g => g.id === selectedGameId.value)?.name || '未选择')
const previewWindows = computed(() => Array.from({ length: Math.min(Math.max(totalInstances.value, 0), MAX_INSTANCES_PER_RUN) }, (_, i) => i))

// 设备搜索 + 下拉多选
const deviceQuery = ref('')
const deviceDropdownOpen = ref(false)

/**
 * 设备顺序完全按 /api/devices 返回顺序：公司顺序 + 公司内产品顺序。
 * 搜索只做过滤，不再按名称重排，避免破坏预设库里定义好的展示顺序。
 */
const filteredDevices = computed(() => {
  const q = deviceQuery.value.trim().toLowerCase()
  return (devices.value || []).filter(d => !q || d.name.toLowerCase().includes(q))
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

// 批量变量：JSON 数组，元素个数必须等于「设备数 × 独立窗口数」，与每个实例一一对应
const variablesText = ref('')
const variableInput = computed(() => {
  const text = variablesText.value.trim()
  if (!text) return { rows: [] as RunVariables[], error: '' }
  try {
    const raw = JSON.parse(text)
    if (!Array.isArray(raw)) return { rows: [] as RunVariables[], error: '必须是 JSON 数组，如 [{"account":"u001"}]' }
    const rows: RunVariables[] = []
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { rows: [], error: '每一项必须是对象' }
      }
      rows.push(item as RunVariables)
    }
    const total = totalInstances.value
    if (!rows.length) return { rows, error: total ? `数组不能为空，需填 ${total} 组（设备数 × 窗口数）` : '请先选择设备' }
    if (!total) return { rows, error: `变量有 ${rows.length} 组，但未选择设备` }
    if (rows.length !== total) {
      return { rows, error: `变量组数必须等于实例数：当前 ${rows.length} 组，需要 ${total} 组（${selectedDeviceIds.value.length} 台 × ${instances.value} 窗口）` }
    }
    return { rows, error: '' }
  } catch (err: any) {
    return { rows: [] as RunVariables[], error: `JSON 解析失败：${err.message}` }
  }
})

// 通用业务动作（全局共享，只含元数据，script 不下发前端）
const availableActions = ref<BusinessActionView[]>([])
const actionSnippet = computed(() => {
  const a = availableActions.value[0]
  if (!a) return ''
  const args = a.params?.length
    ? a.params.map(p => `${p.name}: "\${${p.name}}"`).join(', ')
    : 'key: value'
  return `- action:\n    id: ${a.id}\n    args: { ${args} }`
})
async function loadActions() {
  try {
    const res = await $fetch<{ actions: BusinessActionView[] }>('/api/business-actions')
    availableActions.value = res.actions
  } catch {
    availableActions.value = []
  }
}
void loadActions()

watch(games, (g) => {
  const first = g?.[0]
  if (first && !selectedGameId.value) selectedGameId.value = first.id
}, { immediate: true })

/** 运行步骤：节点顺序即 DSL 执行顺序；用户可增删 */
interface FlowStep {
  uid: number
  key: string
  label: string
  detail?: string
}
const FLOW_PRESETS: Array<{ key: string; label: string; detail?: string }> = [
  { key: 'waitReady', label: '等待就绪', detail: 'mode: dom' },
  { key: 'action', label: '业务动作', detail: 'id: login' },
  { key: 'wait', label: '等待', detail: '1500ms' },
  { key: 'manual', label: '人工接管' },
]
let flowSeq = 0
const flowSteps = ref<FlowStep[]>([])
const flowAddKey = ref('wait')
/** 用户是否手动改过步骤：改过就不再随变量/动作自动重置 */
const flowTouched = ref(false)

function defaultFlowSteps(): FlowStep[] {
  const steps: FlowStep[] = [{ uid: ++flowSeq, ...FLOW_PRESETS[0]! }]
  if (variableInput.value.rows.length && availableActions.value.length) {
    steps.push({ uid: ++flowSeq, ...FLOW_PRESETS[1]! })
  } else {
    steps.push({ uid: ++flowSeq, ...FLOW_PRESETS[3]! })
  }
  return steps
}
// 变量或动作列表变化时，未手动改过则重建默认步骤
watch([variableInput, availableActions], () => {
  if (!flowTouched.value) flowSteps.value = defaultFlowSteps()
}, { immediate: true, deep: true })

function addFlowStep(key: string) {
  const preset = FLOW_PRESETS.find(p => p.key === key)
  if (!preset) return
  flowTouched.value = true
  flowSteps.value = [...flowSteps.value, { uid: ++flowSeq, ...preset }]
}
function removeFlowStep(uid: number) {
  flowTouched.value = true
  flowSteps.value = flowSteps.value.filter(s => s.uid !== uid)
}

/** 把步骤节点拼成 DSL；action 的 args 只取动作必填参数占位符 */
const autoCaseYaml = computed(() => {
  const lines = ['name: 自动生成', 'timeout: 240s', 'steps:']
  for (const s of flowSteps.value) {
    if (s.key === 'action') {
      const a = availableActions.value[0]
      if (!a) continue
      lines.push('  - action:', `      id: ${a.id}`)
      const params = (a.params || []).filter(p => p.required)
      if (params.length) {
        lines.push('      args:')
        for (const p of params) lines.push(`        ${p.name}: "\${${p.name}}"`)
      } else {
        lines.push('      args: {}')
      }
    } else if (s.key === 'waitReady') {
      lines.push('  - waitReady: { mode: dom }')
    } else if (s.key === 'manual') {
      lines.push('  - manual: 请在设备墙观察/操作，完成后点「结束」')
    } else if (s.key === 'wait') {
      lines.push('  - wait: 1500ms')
    }
  }
  return lines.join('\n') + '\n'
})

async function startRun() {
  if (!selectedGameId.value || !selectedDeviceIds.value.length) {
    toast.value = '请选择游戏和至少一台设备'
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
  if (variableInput.value.error) {
    toast.value = `批量变量错误：${variableInput.value.error}`
    return
  }
  submitting.value = true
  toast.value = ''
  try {
    // 每次启动自动生成一份专属用例，历史运行可独立追溯各自的 DSL
    const created = await $fetch<{ id: string }>('/api/cases', {
      method: 'POST',
      body: {
        gameId: selectedGameId.value,
        name: `运行用例 ${new Date().toLocaleString('zh-CN')}`,
        yaml: autoCaseYaml.value,
      },
    })
    const input: CreateRunInput = {
      gameId: selectedGameId.value,
      caseId: created.id,
      deviceIds: selectedDeviceIds.value,
      instances: instances.value,
      variables: variableInput.value.rows.length ? variableInput.value.rows : undefined,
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
  else if (selectedDeviceIds.value.length < MAX_INSTANCES_PER_RUN) selectedDeviceIds.value.push(id)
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

// ---- 运行配置持久化：下次进入首页自动恢复上次配置 ----
function restoreRunConfig() {
  if (typeof window === 'undefined' || !runConfigKey.value) return
  try {
    const raw = window.localStorage.getItem(runConfigKey.value)
    if (!raw) return
    const c = JSON.parse(raw)
    if (typeof c.selectedGameId === 'string') selectedGameId.value = c.selectedGameId
    if (Array.isArray(c.selectedDeviceIds)) selectedDeviceIds.value = c.selectedDeviceIds.filter((x: any) => typeof x === 'string')
    if (Number.isInteger(c.instances) && c.instances >= 1 && c.instances <= MAX_INSTANCES_PER_RUN) instances.value = c.instances
    if (typeof c.variablesText === 'string') variablesText.value = c.variablesText
    if (typeof c.flowTouched === 'boolean') flowTouched.value = c.flowTouched
    if (Array.isArray(c.flowSteps)) {
      const valid = c.flowSteps.filter((s: any) => s && FLOW_PRESETS.some(p => p.key === s.key))
      if (valid.length) {
        flowSteps.value = valid.map((s: any) => ({ uid: ++flowSeq, key: s.key, label: s.label, detail: s.detail }))
      }
    }
  } catch { /* 坏数据忽略，用默认配置 */ }
}
function saveRunConfig() {
  if (typeof window === 'undefined' || !runConfigKey.value) return
  try {
    window.localStorage.setItem(runConfigKey.value, JSON.stringify({
      selectedGameId: selectedGameId.value,
      selectedDeviceIds: selectedDeviceIds.value,
      instances: instances.value,
      variablesText: variablesText.value,
      flowTouched: flowTouched.value,
      flowSteps: flowSteps.value.map(({ uid, ...rest }) => rest),
    }))
  } catch { /* 存储不可用不影响运行 */ }
}
onMounted(restoreRunConfig)
// 同一浏览器切换账号时，恢复到新账号自己的配置
watch(runConfigKey, () => restoreRunConfig())
watch(
  [selectedGameId, selectedDeviceIds, instances, variablesText, flowSteps, flowTouched],
  () => { if (typeof window !== 'undefined') saveRunConfig() },
  { deep: true },
)
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <div class="page-kicker">多设备并行测试</div>
        <h1>一次配置，6 台设备同时跑</h1>
        <p>选择游戏和设备，并行启动独立窗口，画面实时回传。</p>
      </div>
    </div>

    <section id="config" class="stack">
      <div class="section-head">
        <h2>运行配置</h2>
      </div>

      <div class="step-grid">
        <div class="card card--rail">
          <div class="card__head">
            <h2>1 · 游戏</h2>
            <NuxtLink to="/games/manage" class="btn btn--secondary btn--sm">管理游戏</NuxtLink>
          </div>
          <div class="field">
            <label for="game-select">游戏与引擎</label>
            <select id="game-select" v-model="selectedGameId">
              <option v-for="g in games" :key="g.id" :value="g.id">{{ g.name }} ({{ g.engine }})</option>
            </select>
          </div>
          <p v-if="!selectedGameId" class="hint hint--small" style="margin-top:12px">请选择游戏</p>
        </div>

        <div class="card card--rail card--device" :class="{ 'card--raised': deviceDropdownOpen }">
          <div class="card__head">
            <h2>2 · 设备</h2>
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
                :placeholder="selectedDevices.length ? '继续搜索设备…' : '搜索型号，如 iPhone 15 / 华为 Mate / iPad'"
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
          <p class="hint hint--small" style="margin-top:12px">已选 {{ selectedDeviceIds.length }} / {{ MAX_INSTANCES_PER_RUN }} 台，支持手机与平板。</p>
        </div>

        <div class="card card--rail">
          <div class="card__head">
            <h2>3 · 独立窗口</h2>
          </div>
          <div class="field" style="max-width: 100px">
            <label for="inst">每设备窗口数</label>
            <input id="inst" v-model.number="instances" type="number" min="1" :max="MAX_INSTANCES_PER_RUN" />
          </div>
          <p class="hint hint--small" :class="{ 'hint--error': overLimit }" style="margin-top:10px">
            {{ overLimit
              ? `当前共 ${totalInstances} 个实例，超过单次上限 ${MAX_INSTANCES_PER_RUN}`
              : `每台 1–${MAX_INSTANCES_PER_RUN} 个窗口，单次上限 ${MAX_INSTANCES_PER_RUN}` }}
          </p>
        </div>
      </div>

      <div class="card card--rail">
        <div class="card__head">
          <h2>4 · 运行步骤</h2>
          <span class="muted mono">按顺序执行 · 可增删</span>
        </div>
        <div class="flow">
          <template v-for="(s, i) in flowSteps" :key="s.uid">
            <div class="flow__node">
              <div class="flow__circle">{{ i + 1 }}</div>
              <div class="flow__info">
                <strong>{{ s.label }}</strong>
                <span v-if="s.detail" class="flow__detail">{{ s.detail }}</span>
              </div>
              <button class="flow__del" type="button" aria-label="删除步骤" @click="removeFlowStep(s.uid)">×</button>
            </div>
            <div v-if="i < flowSteps.length - 1" class="flow__arrow" aria-hidden="true">→</div>
          </template>
        </div>
        <div class="row" style="margin-top:16px; align-items: flex-end">
          <div class="field" style="min-width: 150px">
            <label for="flow-add">添加步骤</label>
            <select id="flow-add" v-model="flowAddKey">
              <option v-for="p in FLOW_PRESETS" :key="p.key" :value="p.key">{{ p.label }}</option>
            </select>
          </div>
          <button class="btn btn--secondary btn--sm" style="padding-bottom:12px" @click="flowAddKey && addFlowStep(flowAddKey)">＋ 添加</button>
        </div>
        <p class="hint hint--small" style="margin-top:10px">当前用例由这些步骤自动生成，[变量] 会替换为批量变量的值。</p>
      </div>

      <div class="card card--rail">
        <div class="card__head">
          <h2>5 · 批量变量</h2>
          <span class="muted mono">可选 · 同一套动作 × 不同参数</span>
        </div>
        <div class="field">
          <label for="batch-vars">变量 JSON（每行一组，敏感值只存服务端运行记录）</label>
          <textarea
            id="batch-vars"
            v-model="variablesText"
            rows="5"
            spellcheck="false"
            placeholder='[{"account":"8554662777"},{"account":"8344555687"}]'
          />
        </div>
        <p class="hint hint--small" :class="{ 'hint--error': variableInput.error }">
          {{ variableInput.error
            ? variableInput.error
            : variableInput.rows.length
              ? `已填 ${variableInput.rows.length} 组，与 ${selectedDeviceIds.length} 台 × ${instances.value} 窗口一一对应；用例中用 \${account} 引用`
              : '不填则不自动登录；每组填 account 即可，验证码默认 888888（可用 code 覆盖）' }}
        </p>
        <details v-if="availableActions.length" class="action-help">
          <summary>可用通用动作（{{ availableActions.length }}）· 点击展开</summary>
          <div v-for="a in availableActions" :key="a.id" class="action-help__item">
            <code>{{ a.id }}</code>
            <span>{{ a.label }}</span>
            <span v-if="a.params?.length" class="action-help__params">参数：{{ a.params.map(p => p.name).join(', ') }}</span>
          </div>
          <pre class="action-help__snippet">{{ actionSnippet }}</pre>
        </details>
        <p v-else class="hint hint--small">未加载业务动作：内置动作在 config/business-actions/，可放到 data/business-actions/ 覆盖</p>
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
          <div class="preview__row"><span>用例</span><span>启动时自动生成</span></div>
          <div class="preview__row"><span>窗口</span><span>{{ totalInstances }} / {{ MAX_INSTANCES_PER_RUN }}</span></div>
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

      <div class="launch">
        <div class="launch__meta">
          <span class="page-kicker">READY TO LAUNCH</span>
          <strong>{{ totalInstances }} 个独立窗口 · {{ selectedDeviceIds.length }} 台设备</strong>
          <span class="hint">{{ variableInput.rows.length ? `${variableInput.rows.length} 组变量 · 将自动登录` : '无批量变量 · 启动后保持打开，需手动点「结束」' }}</span>
        </div>
        <button class="btn btn--primary launch__btn" :disabled="submitting || !selectedGameId || !selectedDeviceIds.length || overLimit || !!variableInput.error" @click="startRun">
          <span>{{ submitting ? '正在启动…' : '启动批量运行' }}</span>
          <span class="launch__arrow" aria-hidden="true">→</span>
        </button>
        <p v-if="toast" class="notice launch__error" role="alert">{{ toast }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.launch__error {
  flex: 0 0 100%;
  margin: 0;
}
.flow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.flow__node {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 30px 10px 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--stage);
}
.flow__circle {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: 50%;
  background: var(--action);
  color: var(--action-ink);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
}
.flow__info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.flow__info strong {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
}
.flow__detail {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--muted);
}
.flow__del {
  position: absolute;
  top: 50%;
  right: 8px;
  transform: translateY(-50%);
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}
.flow__del:hover {
  color: var(--danger);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
}
.flow__arrow {
  color: var(--accent);
  font-size: 18px;
  line-height: 1;
}
.hint--small {
  font-size: 12px;
  opacity: .85;
}
.hint--small.hint--error {
  opacity: 1;
  color: var(--danger);
  font-weight: 600;
}
/* 卡片头部按钮（管理游戏 / 清空）与标题水平对齐；覆盖全局对设备清空按钮的绝对定位，
   避免禁用时 transform 被重置导致按钮下移 */
:deep(.step-grid .card__head > .btn) {
  position: static;
  top: auto;
  right: auto;
  transform: none;
  margin-left: auto;
}
/* 三张卡片头部等高（与 34px 按钮同高），否则独立窗口只有标题、头部偏矮，
   下方输入框会比设备卡片的高约 10px，无法水平对齐 */
:deep(.step-grid .card__head) {
  min-height: 34px;
}
.launch {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  margin-top: 28px;
  padding: 22px 24px;
  border-radius: 16px;
  border: 1px solid color-mix(in oklab, var(--accent) 32%, transparent);
  background: linear-gradient(120deg, color-mix(in oklab, var(--accent) 10%, var(--surface)), var(--surface) 60%);
  box-shadow: 0 8px 28px color-mix(in oklab, var(--ink) 8%, transparent);
}
.launch__meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.launch__meta strong {
  font-size: var(--t-h3);
  font-weight: 600;
}
.launch__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 48px;
  padding: 0 26px;
  font-size: 15px;
  font-weight: 600;
  border-radius: 10px;
  transition: transform .15s ease, box-shadow .15s ease, filter .15s ease;
}
.launch__btn:not(:disabled):hover {
  transform: translateY(-2px);
  box-shadow: 0 10px 22px color-mix(in oklab, var(--ink) 18%, transparent);
  filter: brightness(1.06);
}
.launch__arrow {
  font-size: 18px;
  line-height: 1;
}
@media (max-width: 720px) {
  .launch { flex-direction: column; align-items: stretch; }
  .launch__btn { width: 100%; }
}
.action-help {
  margin-top: 14px;
  border: 1px solid color-mix(in oklab, var(--ink) 18%, transparent);
  border-radius: 10px;
  padding: 10px 12px;
}
.action-help summary {
  cursor: pointer;
  color: var(--muted);
  font-size: 13px;
}
.action-help__item {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
  padding: 8px 0;
  font-size: 13px;
  border-bottom: 1px solid color-mix(in oklab, var(--ink) 10%, transparent);
}
.action-help__item code {
  font-family: var(--font-mono);
  font-weight: 600;
}
.action-help__params {
  color: var(--muted);
  font-size: 12px;
}
.action-help__snippet {
  margin: 12px 0 2px;
  padding: 10px 12px;
  border-radius: 8px;
  background: color-mix(in oklab, var(--ink) 8%, var(--bg));
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
}
</style>
