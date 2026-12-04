<script setup lang="ts">
import type { RunRecord } from '#shared/types'
import { finishAllRun } from '~/composables/useLiveStream'

const route = useRoute()
const id = computed(() => String(route.params.id))
const { data: run, refresh } = await useFetch<RunRecord>(`/api/runs/${id.value}`)

const tab = ref<'wall' | 'report'>('wall')
const finishingAll = ref(false)
const toast = ref('')
const wall = ref<{ batchRotate: () => Promise<void>; batchBusy: boolean } | null>(null)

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
  const r = await $fetch<RunRecord>(`/api/runs/${id.value}`).catch(() => null)
  if (r) run.value = r
}, 2000)
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <div v-if="run">
    <div class="page-head">
      <div>
        <div class="page-kicker">运行详情</div>
        <h1>设备墙</h1>
        <p class="mono">{{ run.id }} · <span class="badge" :class="run.status">{{ run.status }}</span> · {{ run.devices.length }} 个窗口</p>
      </div>
      <div class="row">
        <div class="tabs" role="tablist" aria-label="运行视图">
          <button class="tab" role="tab" :aria-selected="tab === 'wall'" @click="tab = 'wall'">设备墙</button>
          <button class="tab" role="tab" :aria-selected="tab === 'report'" @click="tab = 'report'">报告</button>
        </div>
        <button
          v-if="run.status === 'running'"
          class="btn btn--secondary"
          :disabled="finishingAll || wall?.batchBusy"
          @click="wall?.batchRotate()"
        >{{ wall?.batchBusy ? '旋转中…' : '全部旋转' }}</button>
        <button
          v-if="run.status === 'running'"
          class="btn btn--danger"
          :disabled="finishingAll"
          @click="finishAll"
        >{{ finishingAll ? '结束中…' : '结束全部窗口' }}</button>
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
    />
    <RunReport v-if="tab === 'report'" :run="run" />

    <div style="margin-top:24px"><NuxtLink to="/runs" class="btn btn--secondary btn--sm">← 运行历史</NuxtLink></div>
  </div>
</template>
