<script setup lang="ts">
import type { DeviceRun } from '#shared/types'
import { useConsoleLog } from '~/composables/useConsoleLog'

/** 日志主体：设备列表 + 工具栏 + 日志行。运行详情页 tab 与独立日志页共用。 */
const props = defineProps<{
  runId: string
  devices: DeviceRun[]
  /** 从设备墙「日志」按钮进入时指定默认设备；不传则第一台 */
  initialDeviceIdx?: number
  /** 勾选状态与已开启设备由父组件持有：本组件切 tab 会被 v-if 销毁重建 */
  enableLog: boolean
  enabledDevices: string[]
  /** 自动滚动按实例独立存储（key = 设备序号），默认开启 */
  autoScrollByDevice: Record<number, boolean>
  /** 开启日志的失败提示按实例独立，避免切实例后沿用上一台的失败状态 */
  failByDevice: Record<number, { hint: string; message: string; details: string[] } | null>
}>()
const emit = defineEmits<{
  'update:enableLog': [value: boolean]
  'log-enabled': [idx: number]
  'update:autoScroll': [idx: number, value: boolean]
  'update:fail': [idx: number, value: { hint: string; message: string; details: string[] } | null]
}>()

const activeIdx = ref(0)
// 从设备墙点进来时定位到对应设备；用户之后在设备列表里手动切换不受影响。
watch(() => props.initialDeviceIdx, (v) => {
  if (typeof v === 'number' && v >= 0 && v < props.devices.length) activeIdx.value = v
}, { immediate: true })
const deviceIdx = computed(() => activeIdx.value)
const current = computed(() => props.devices[activeIdx.value])
const { events, connected, complete, sendCommand } = useConsoleLog(toRef(props, 'runId'), deviceIdx)

const level = ref<'all' | 'info' | 'warn' | 'error'>('all')
const keyword = ref('')
/** 每个实例各自记住自动滚动开关；未设置过则默认开启 */
const autoScroll = computed({
  get: () => props.autoScrollByDevice[deviceIdx.value] ?? true,
  set: (v: boolean) => emit('update:autoScroll', deviceIdx.value, v),
})
const logBox = ref<HTMLElement | null>(null)

/** 勾选后对当前设备执行服务端配置的「开启日志」命令（在 casino iframe 上下文） */
const logBusy = ref(false)
/** 当前实例的失败提示，由父组件按实例存储；切实例不沿用上一台的状态 */
const failInfo = computed(() => props.failByDevice[deviceIdx.value] || null)
const showFailDetail = ref(false)
watch(deviceIdx, () => { showFailDetail.value = false })
/** 只在失败时显示提示；成功状态由勾选框体现，不额外显示文字 */
const hintText = computed(() => failInfo.value?.hint || '')
watch(
  [() => props.enableLog, connected, deviceIdx, () => props.runId],
  async ([on, isConnected, idx]) => {
    if (!on || !isConnected || logBusy.value) return
    const key = `${props.runId}:${idx}`
    // 切回日志 tab 时 connected 从 false 变 true 会再次触发；已开启的设备不重复执行
    if (props.enabledDevices.includes(key)) return
    logBusy.value = true
    showFailDetail.value = false
    emit('update:fail', idx, null)
    try {
      await sendCommand('enable-cocos-debug')
      emit('log-enabled', idx)
    } catch (err: any) {
      const message = String(err?.message || err || '命令执行失败')
      emit('update:fail', idx, { hint: `开启失败：${message}`, message, details: Array.isArray(err?.details) ? err.details : [] })
      // 失败时回退勾选，用户重新勾选即可重试
      emit('update:enableLog', false)
    } finally {
      logBusy.value = false
    }
  },
)
function onEnableLogChange(ev: Event) {
  emit('update:enableLog', (ev.target as HTMLInputElement).checked)
}

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return events.value.filter((e) => {
    if (level.value !== 'all' && e.level !== level.value) return false
    if (kw && !`${e.type} ${e.text}`.toLowerCase().includes(kw)) return false
    return true
  })
})

watch(filtered, async () => {
  if (!autoScroll.value) return
  await nextTick()
  if (logBox.value) logBox.value.scrollTop = logBox.value.scrollHeight
})

function fmt(ts: number) {
  const d = new Date(ts)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

function clear() { events.value = [] }
function countBy(lv: 'info' | 'warn' | 'error') { return events.value.filter(e => e.level === lv).length }
</script>

<template>
  <div class="log-viewer">
    <aside class="lv-devices" aria-label="设备列表">
      <button
        v-for="(d, i) in devices"
        :key="i"
        class="lv-device"
        :class="{ active: i === activeIdx }"
        @click="activeIdx = i"
      >
        <span class="lv-device__idx mono">#{{ d.instanceIndex ?? i }}</span>
        <span class="lv-device__name">{{ d.name }}</span>
        <span class="badge" :class="d.status">{{ d.status }}</span>
      </button>
    </aside>

    <section class="lv-console">
      <div class="lv-toolbar">
        <div class="lv-levels" role="group" aria-label="日志级别">
          <button class="lv-pill" :class="{ on: level === 'all' }" @click="level = 'all'">全部 <b>{{ events.length }}</b></button>
          <button class="lv-pill" :class="{ on: level === 'info' }" @click="level = 'info'">信息 <b>{{ countBy('info') }}</b></button>
          <button class="lv-pill" :class="{ on: level === 'warn' }" @click="level = 'warn'">警告 <b>{{ countBy('warn') }}</b></button>
          <button class="lv-pill" :class="{ on: level === 'error' }" @click="level = 'error'">错误 <b>{{ countBy('error') }}</b></button>
        </div>
        <div class="lv-tools">
          <input v-model="keyword" class="lv-search" placeholder="过滤日志…" aria-label="过滤日志" />
          <label class="lv-check"><input v-model="autoScroll" type="checkbox" />自动滚动</label>
          <label class="lv-check"><input type="checkbox" :checked="enableLog" :disabled="logBusy" @change="onEnableLogChange" />开启日志</label>
          <span v-if="hintText" class="lv-hint" :class="{ fail: !!failInfo }" :title="hintText">{{ hintText }}</span>
          <div v-if="failInfo" class="lv-fail">
            <button class="lv-fail-more" @click="showFailDetail = !showFailDetail">{{ showFailDetail ? '收起' : '详情' }}</button>
            <div v-if="showFailDetail" class="lv-fail-detail">
              <div class="lv-fail-title">{{ failInfo.message }}</div>
              <template v-if="failInfo.details.length">
                <div class="lv-fail-sub">当前页面 frame 列表：</div>
                <ul>
                  <li v-for="(u, i) in failInfo.details.slice(0, 12)" :key="i">{{ u }}</li>
                  <li v-if="failInfo.details.length > 12">… 另有 {{ failInfo.details.length - 12 }} 个</li>
                </ul>
              </template>
            </div>
          </div>
          <button class="lv-clear" @click="clear">清空</button>
          <a
            v-if="current?.consoleLogKey"
            class="lv-download"
            :href="`/api/artifacts/${current.consoleLogKey}`"
            target="_blank"
            rel="noopener"
          >下载完整日志</a>
        </div>
      </div>

      <div class="lv-status mono">
        <span :class="connected ? 'ok' : 'muted'">{{ connected ? '● 实时' : '○ 未连接' }}</span>
        <span v-if="complete" class="muted">· 运行已结束，显示最近 500 条</span>
        <span v-else class="muted">· 最近 500 条</span>
      </div>

      <div ref="logBox" class="lv-lines mono" role="log" aria-live="polite">
        <div v-for="(e, i) in filtered" :key="i" class="lv-line" :class="e.level">
          <span class="lv-ts">{{ fmt(e.ts) }}</span>
          <span class="lv-lv">{{ e.level.toUpperCase() }}</span>
          <span class="lv-txt">{{ e.text }}</span>
        </div>
        <span v-if="!filtered.length" class="empty">暂无日志</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.log-viewer { display: grid; grid-template-columns: 220px 1fr; gap: 16px; min-height: 68vh; }
.lv-devices { display: flex; flex-direction: column; gap: 6px; }
.lv-device { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--surface); text-align: left; cursor: pointer; transition: border-color .15s, background .15s; }
.lv-device:hover { border-color: var(--line-strong); }
.lv-device.active { border-color: var(--accent); background: color-mix(in oklab, var(--accent) 8%, var(--surface)); }
.lv-device__idx { color: var(--muted); font-size: 12px; }
.lv-device__name { flex: 1; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.lv-console { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: var(--r-md); overflow: hidden; }
.lv-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border-bottom: 1px solid var(--line); }
.lv-levels { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--line); border-radius: 999px; background: color-mix(in oklab, var(--muted) 6%, var(--surface)); }
.lv-pill { display: inline-flex; align-items: center; gap: 5px; padding: 5px 12px; border: 0; border-radius: 999px; background: transparent; color: var(--muted); font-size: 12px; white-space: nowrap; cursor: pointer; transition: background .15s, color .15s; }
.lv-pill b { font-family: var(--font-mono); font-weight: 500; font-size: 11px; opacity: .75; }
.lv-pill:hover { color: var(--ink); }
.lv-pill.on { background: var(--surface); color: var(--accent); font-weight: 500; box-shadow: 0 1px 3px rgb(23 41 51 / .12); }
.lv-tools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.lv-search { width: 170px; padding: 6px 10px; font-size: 12px; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--surface); color: var(--ink); }
.lv-search:focus { outline: none; border-color: var(--accent); }
.lv-check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); white-space: nowrap; cursor: pointer; }
/* 覆盖全局 input:focus 的焦点光圈，避免 checkbox 点击后出现黑框 */
.lv-check input { accent-color: var(--accent); width: 14px; height: 14px; margin: 0; }
.lv-check input:focus,
.lv-check input:focus-visible { outline: none; box-shadow: none; border-color: var(--line); }
.lv-hint { font-size: 12px; color: var(--muted); white-space: nowrap; max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
.lv-hint.fail { color: var(--danger); }
.lv-fail { position: relative; display: inline-flex; align-items: center; }
.lv-fail-more { padding: 0; border: 0; background: none; color: var(--danger); font-size: 12px; text-decoration: underline; cursor: pointer; }
.lv-fail-detail { position: absolute; top: calc(100% + 8px); right: 0; z-index: 20; width: min(560px, 78vw); max-height: 320px; overflow: auto; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); box-shadow: 0 8px 24px rgb(0 0 0 / .16); font-size: 12px; line-height: 1.5; }
.lv-fail-title { color: var(--ink); font-weight: 500; word-break: break-word; }
.lv-fail-sub { margin-top: 8px; color: var(--muted); }
.lv-fail-detail ul { margin: 4px 0 0; padding-left: 18px; }
.lv-fail-detail li { color: var(--muted); word-break: break-all; padding: 1px 0; }
.lv-clear, .lv-download { padding: 5px 10px; font-size: 12px; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--surface); color: var(--ink); text-decoration: none; white-space: nowrap; cursor: pointer; transition: border-color .15s; }
.lv-clear:hover, .lv-download:hover { border-color: var(--accent); }
.lv-download { border-color: var(--accent); color: var(--accent); }

.lv-status { display: flex; gap: 6px; padding: 6px 12px; font-size: 12px; border-bottom: 1px solid var(--line); }
.lv-status .ok { color: var(--ok, #3fb950); }
.lv-lines { flex: 1; max-height: 68vh; overflow-y: auto; padding: 8px 12px; font-size: 12px; line-height: 1.6; }
.lv-line { display: grid; grid-template-columns: 96px 52px 1fr; gap: 8px; padding: 2px 0; border-bottom: 1px solid var(--line); }
.lv-line .lv-ts { color: var(--muted); }
.lv-line .lv-lv { font-size: 11px; }
.lv-line .lv-txt { white-space: pre-wrap; word-break: break-all; }
.lv-line.warn .lv-lv, .lv-line.warn .lv-txt { color: var(--warn); }
.lv-line.error .lv-lv, .lv-line.error .lv-txt { color: var(--danger); }
.empty { color: var(--muted); }
@media (max-width: 900px) {
  .log-viewer { grid-template-columns: 1fr; }
  .lv-devices { flex-direction: row; flex-wrap: wrap; }
}
</style>
