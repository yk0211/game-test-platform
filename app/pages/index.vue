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

/** 登录业务动作（id=login）：运行步骤配置了它时，每个实例必须在批量变量里提供 account */
const loginAction = computed(() => availableActions.value.find(a => a.id === 'login') || null)
/** 运行步骤中 action 节点实际使用的动作：优先 login，否则回退到第一个可用动作 */
const flowAction = computed(() => loginAction.value || availableActions.value[0] || null)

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
/** 运行步骤中是否配置了登录动作（决定批量变量必填 / 启动前校验） */
const flowHasLoginAction = computed(() =>
  flowAction.value?.id === 'login' && flowSteps.value.some(s => s.key === 'action'),
)
/** 登录动作的必填参数名（如 account） */
const flowRequiredParams = computed(() =>
  flowAction.value?.id === 'login'
    ? (flowAction.value.params || []).filter(p => p.required).map(p => p.name)
    : [],
)
/** 填了批量变量但运行步骤里没有登录动作：变量不会被使用，需要提醒补齐步骤或清空变量 */
const varsWithoutLoginStep = computed(() => variableInput.value.rows.length > 0 && !flowHasLoginAction.value)

function actionStepPreset() {
  const base = FLOW_PRESETS.find(p => p.key === 'action')!
  const a = flowAction.value
  return { key: base.key, label: base.label, detail: a ? `id: ${a.id}` : base.detail }
}

function defaultFlowSteps(): FlowStep[] {
  const steps: FlowStep[] = [{ uid: ++flowSeq, ...FLOW_PRESETS[0]! }]
  if (variableInput.value.rows.length && availableActions.value.length) {
    steps.push({ uid: ++flowSeq, ...actionStepPreset() })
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
  const step = key === 'action' ? actionStepPreset() : preset
  flowSteps.value = [...flowSteps.value, { uid: ++flowSeq, ...step }]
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
      const a = flowAction.value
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
  // 填了批量变量却没配置登录业务动作：变量不会被执行，启动前拦下
  if (varsWithoutLoginStep.value) {
    toast.value = '已填写批量变量，但运行步骤未配置登录业务动作（login）：请添加「业务动作」步骤，或清空批量变量'
    return
  }
  // 运行步骤里配置了登录业务动作时，每个实例都需要变量提供账号等必填参数
  if (flowHasLoginAction.value) {
    const rows = variableInput.value.rows
    if (!rows.length) {
      toast.value = '运行步骤已配置登录动作：请先在「批量变量」填写数据（每个实例一组，含 account）'
      return
    }
    for (let i = 0; i < rows.length; i++) {
      for (const name of flowRequiredParams.value) {
        const v = rows[i]![name]
        if (v === undefined || v === null || String(v).trim() === '') {
          toast.value = `批量变量第 ${i + 1} 组缺少登录动作必填字段 ${name}`
          return
        }
      }
    }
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
        <div class="row flow-add">
          <div class="field" style="min-width: 150px">
            <label for="flow-add">添加步骤</label>
            <select id="flow-add" v-model="flowAddKey">
              <option v-for="p in FLOW_PRESETS" :key="p.key" :value="p.key">{{ p.label }}</option>
            </select>
          </div>
          <button class="btn btn--secondary btn--sm" @click="flowAddKey && addFlowStep(flowAddKey)">＋ 添加</button>
        </div>
        <p class="hint hint--small" style="margin-top:10px">当前用例由这些步骤自动生成，[变量] 会替换为批量变量的值。</p>
      </div>

      <div class="card card--rail">
        <div class="card__head">
          <h2>5 · 批量变量</h2>
          <span class="muted mono">{{ flowHasLoginAction ? '必填 · 登录动作需要 account' : '可选 · 同一套动作 × 不同参数' }}</span>
        </div>
        <div class="field">
          <label for="batch-vars">变量 JSON（数组，每个实例一组；敏感值只存服务端运行记录）</label>
          <textarea
            id="batch-vars"
            v-model="variablesText"
            class="batch-vars"
            rows="1"
            spellcheck="false"
            placeholder='[{"account":"8554662777"},{"account":"8344555687"}]'
          />
        </div>
        <p
          class="hint hint--small"
          :class="{
            'hint--error': variableInput.error || varsWithoutLoginStep || (flowHasLoginAction && !variableInput.rows.length),
            'hint--nowrap': !variableInput.error && !varsWithoutLoginStep && !(flowHasLoginAction && !variableInput.rows.length),
          }"
        >
          {{ variableInput.error
            ? variableInput.error
            : variableInput.rows.length
              ? varsWithoutLoginStep
                ? `已填 ${variableInput.rows.length} 组，但运行步骤未配置登录动作：请添加「业务动作」步骤`
                : `已填 ${variableInput.rows.length} 组，与 ${selectedDeviceIds.length} 台 × ${instances} 窗口一一对应；用例中用 \${account} 引用`
              : flowHasLoginAction
                ? '运行步骤已配登录动作，必须填写变量：每个实例一组，含 account'
                : '不填不登录；填 account，验证码 888888（code 可覆盖）' }}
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
/* 添加步骤行：按钮与左侧 select 垂直居中对齐（select 高 44px、按钮高 34px → 底部留 5px 抵消差值的下半部分） */
.flow-add {
  margin-top: 16px;
  align-items: flex-end;
}
.flow-add .btn {
  height: 34px;
  margin-bottom: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.hint--small {
  font-size: 12px;
  opacity: .85;
}
/* 卡片上下间距与左右栅格间距统一为 16px：去掉全局 .card 的 margin-bottom（否则叠加 .stack gap 变 32px） */
.card {
  margin-bottom: 0;
}
/* 批量变量输入框：单行固定高度（与其它输入框 44px 对齐），不随内容/拖拽改变高度，长 JSON 横向滚动 */
.batch-vars {
  height: 44px;
  min-height: 44px;
  padding-top: 10px;
  padding-bottom: 10px;
  line-height: 22px;
  white-space: pre;
  overflow-x: auto;
  overflow-y: hidden;
  resize: none;
}
/* 批量变量卡片的说明：三栏布局下卡片内容宽约 352px，桌面端强制单行（字号与其它卡片提示一致）；
   窄屏（<1280px 卡片变窄）保持可换行，避免文字溢出卡片 */
@media (min-width: 1280px) {
  .hint--nowrap {
    white-space: nowrap;
  }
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
  /* 与上方卡片间距保持一致：卡片自身 margin-bottom 16 + .stack gap 16，这里不再额外加间距 */
  margin-top: 0;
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
