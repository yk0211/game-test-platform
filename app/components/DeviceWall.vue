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
    <div v-if="devices.length" class="wall">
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
    <div v-else class="card empty">该运行没有设备窗口。</div>
  </div>
</template>
