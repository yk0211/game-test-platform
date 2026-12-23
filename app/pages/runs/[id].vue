<script setup lang="ts">
import type { RunRecord } from '#shared/types'
import { finishAllRun } from '~/composables/useLiveStream'

const route = useRoute()
const id = computed(() => String(route.params.id))
const { data: run, refresh } = await useFetch<RunRecord>(`/api/runs/${id.value}`)

// logs 是 runs-id 的子路由，旧链接 /runs/:id/logs 由 logs.vue 重定向回 ?view=logs。
// 这里只为兼容子路由保留出口，正常日志内容已改为页内 LogViewer tab。
const isLogs = computed(() => String(route.name || '').endsWith('-logs'))

// 兼容 /runs/:id/logs 重定向过来的 ?view=logs，直接落到日志 tab
const tab = ref<'wall' | 'report' | 'logs'>(route.query.view === 'logs' ? 'logs' : 'wall')
// 同一路由组件在重定向后会被复用，需监听 query 变化同步 tab
watch(() => route.query.view, (v) => {
  if (v === 'logs') tab.value = 'logs'
}, { immediate: true })
const finishingAll = ref(false)
const toast = ref('')
const wall = ref<{ batchRotate: () => Promise<void>; batchBusy: boolean } | null>(null)
/** 从设备墙「日志」按钮进入时，指定日志面板默认选中的设备 */
const logDeviceIdx = ref(0)
function openLogs(idx: number) {
  logDeviceIdx.value = idx
  tab.value = 'logs'
}
/** 日志页「开启日志」勾选与已开启设备：提升到父组件，
 *  LogViewer 在 tab 切换时被 v-if 销毁，状态放组件内会丢失。 */
const enableEngineLog = ref(false)
const enabledLogDevices = ref<string[]>([])
function onLogEnabled(idx: number) {
  const key = `${id.value}:${idx}`
  if (!enabledLogDevices.value.includes(key)) enabledLogDevices.value.push(key)
}
/** 自动滚动按实例独立设置，且跨 tab 保留 */
const autoScrollByDevice = ref<Record<number, boolean>>({})
function setAutoScroll(idx: number, on: boolean) {
  autoScrollByDevice.value = { ...autoScrollByDevice.value, [idx]: on }
}
/** 开启日志的失败提示按实例独立，避免切实例后沿用上一台的失败状态 */
type LogFailInfo = { hint: string; message: string; details: string[] }
const logFailByDevice = ref<Record<number, LogFailInfo | null>>({})
function setLogFail(idx: number, info: LogFailInfo | null) {
  logFailByDevice.value = { ...logFailByDevice.value, [idx]: info }
}

/** 多开时不用逐窗口点「结束」，一次给所有仍在运行的窗口发结束信号 */
async function finishAll() {
  if (finishingAll.value) return
  finishingAll.value = true
  toast.value = ''
  try {
    const count = await finishAllRun(id.value)
    toast.value = `已向 ${count} 个窗口发送结束指令`
    await refresh()
  } catch (err: any) {
    toast.value = err.data?.statusMessage || err.message || '结束失败'
  } finally {
    finishingAll.value = false
  }
}
const timer = setInterval(async () => {
  // 日志子路由由 logs.vue 自己管理数据，父组件不必轮询
  if (isLogs.value) return
  const r = await $fetch<RunRecord>(`/api/runs/${id.value}`).catch(() => null)
  if (r) run.value = r
}, 2000)
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <!-- 兼容旧子路由：logs.vue 只做重定向，不渲染内容 -->
  <NuxtPage v-if="isLogs" />
  <div v-else-if="run">
    <div class="page-head">
      <div>
        <div class="page-kicker">运行详情</div>
        <h1>{{ tab === 'logs' ? 'Console 日志' : tab === 'report' ? '运行报告' : '设备墙' }}</h1>
        <p class="mono">{{ run.id }} · <span class="badge" :class="run.status">{{ run.status }}</span> · {{ run.devices.length }} 个窗口</p>
      </div>
      <div class="row">
        <button
          v-if="tab === 'wall' && run.status === 'running'"
          class="btn btn--danger"
          :disabled="finishingAll"
          @click="finishAll"
        >{{ finishingAll ? '结束中…' : '结束全部窗口' }}</button>
        <button
          v-if="tab === 'wall' && run.status === 'running'"
          class="btn btn--secondary"
          :disabled="finishingAll || wall?.batchBusy"
          @click="wall?.batchRotate()"
        >{{ wall?.batchBusy ? '旋转中…' : '全部旋转' }}</button>
        <div class="tabs" role="tablist" aria-label="运行视图">
          <button class="tab" role="tab" :aria-selected="tab === 'wall'" @click="tab = 'wall'">设备墙</button>
          <button class="tab" role="tab" :aria-selected="tab === 'report'" @click="tab = 'report'">报告</button>
          <button class="tab" role="tab" :aria-selected="tab === 'logs'" @click="tab = 'logs'">日志</button>
        </div>
      </div>
    </div>

    <p v-if="toast" class="notice" role="alert">{{ toast }}</p>

    <!-- 用 v-show 而非 v-if：切换 tab 时保持设备墙挂载，WS 订阅与 canvas 最后一帧不丢失，
         避免切回后因实时帧流不重放历史帧而黑屏 -->
    <DeviceWall
      ref="wall"
      v-show="tab === 'wall'"
      :run-id="run.id"
      :devices="run.devices"
      :active="run.status === 'running'"
      @open-logs="openLogs"
    />
    <RunReport v-if="tab === 'report'" :run="run" />
    <!-- 日志作为页内 tab 直接切换，不再跳转独立 URL；用 v-if 切走时断开 WS 订阅 -->
    <LogViewer
      v-if="tab === 'logs'"
      :run-id="run.id"
      :devices="run.devices"
      :initial-device-idx="logDeviceIdx"
      v-model:enable-log="enableEngineLog"
      :enabled-devices="enabledLogDevices"
      @log-enabled="onLogEnabled"
      :auto-scroll-by-device="autoScrollByDevice"
      @update:auto-scroll="setAutoScroll"
      :fail-by-device="logFailByDevice"
      @update:fail="setLogFail"
    />
  </div>
</template>
