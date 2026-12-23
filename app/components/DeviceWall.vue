<script setup lang="ts">
/** 10 路设备墙：每路一个 LiveCanvas，画面等比适配格子显示 */
import type { DeviceRun } from '#shared/types'

const props = defineProps<{
  runId: string
  devices: DeviceRun[]
  /** 运行是否仍在进行：只有进行中才允许画面点击接管 */
  active?: boolean
}>()
/** 单设备「日志」按钮：上抛设备序号，由页面切到日志 tab 并定位 */
const emit = defineEmits<{ openLogs: [deviceIdx: number] }>()

/** 批量旋转：统一把所有窗口切到横屏或恢复竖屏（每个窗口的 CDP 视口独立设置） */
const canvases = ref<Array<{ setRotated: (v: boolean) => Promise<boolean> } | null>>([])
/** 全局布局状态由每路设备的服务端状态推导，不再单独维护 */
const allRotated = computed(() => props.devices.length > 0 && props.devices.every(d => d.landscape === true))
const batchBusy = ref(false)
async function batchRotate() {
  if (!props.active || batchBusy.value || !canvases.value.length) return
  batchBusy.value = true
  const target = !allRotated.value
  try {
    // 等每一路 CDP 回执：只有全部成功才算完成；实际布局由服务端状态广播/轮询推导。
    const results = await Promise.all(canvases.value.map(c => c?.setRotated(target) ?? Promise.resolve(false)))
    if (results.some(ok => !ok)) console.warn(`[device-wall] 批量旋转未完成：${results.filter(ok => !ok).length} 路失败`)
  } finally {
    batchBusy.value = false
  }
}
defineExpose({ batchRotate, batchBusy })
</script>

<template>
  <div>
    <div v-if="devices.length">
      <div class="wall" :class="{ 'wall--rotated': allRotated }">
        <LiveCanvas
          v-for="(d, i) in devices"
          :key="`${runId}-${i}`"
          ref="canvases"
          :run-id="runId"
          :device-idx="i"
          :name="d.name"
          :viewport="d.viewport"
          :dpr="d.liveDpr || d.deviceScaleFactor"
          :actual-viewport="d.actualViewport"
          :screenshots="d.screenshots"
          :active="active"
          :device-status="d.status"
          :landscape="d.landscape"
          @open-logs="(idx: number) => emit('openLogs', idx)"
        />
      </div>
    </div>
    <div v-else class="card empty">该运行没有设备窗口。</div>
  </div>
</template>

<style scoped>
/* 默认 4 列；旋转为横屏后切到 2 列，让画面更大；手机窄屏退回单列 */
.wall { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; align-items: start; }
.wall--rotated { grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 900px) { .wall { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
