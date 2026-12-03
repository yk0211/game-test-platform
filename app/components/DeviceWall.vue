<script setup lang="ts">
/** 10 路设备墙：每路一个 LiveCanvas，画面等比适配格子显示 */
import type { DeviceRun } from '#shared/types'

const props = defineProps<{
  runId: string
  devices: DeviceRun[]
  /** 运行是否仍在进行：只有进行中才允许画面点击接管 */
  active?: boolean
}>()
</script>

<template>
  <div>
    <div class="wall">
      <LiveCanvas
        v-for="(d, i) in devices"
        :key="`${runId}-${i}`"
        :run-id="runId"
        :device-idx="i"
        :name="d.name"
        :viewport="d.viewport"
        :dpr="d.deviceScaleFactor"
        :actual-viewport="d.actualViewport"
        :screenshots="d.screenshots"
        :active="active"
      />
    </div>
  </div>
</template>

<style scoped>
/* 固定 4 列：一行最多 4 台，超过自动换行；窄屏退回 2 列 */
.wall { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; align-items: start; }
@media (max-width: 900px) { .wall { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
