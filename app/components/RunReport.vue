<script setup lang="ts">
import type { RunRecord } from '#shared/types'

/** 汇总报告：设备对比、失败原因、截图/录屏链接、事件时间线 */
const props = defineProps<{ run: RunRecord }>()

const failedCount = computed(() => props.run.devices.filter(d => d.status === 'failed').length)
const fmt = (ts?: number) => ts ? new Date(ts).toLocaleTimeString() : '-'
</script>

<template>
  <div>
    <div class="card">
      <h2>运行汇总</h2>
      <div class="row">
        <span class="badge" :class="run.status">{{ run.status }}</span>
        <span class="muted">设备 {{ run.devices.length }} 台 · 失败 {{ failedCount }} 台 · 耗时 {{ fmt(run.finishedAt) }}</span>
      </div>
      <p v-if="run.error" class="muted" style="color: var(--fail)">{{ run.error }}</p>
    </div>

    <div class="card">
      <h2>设备对比</h2>
      <table>
        <thead>
          <tr><th>设备</th><th>视口 / DPR</th><th>状态</th><th>FPS p5</th><th>录屏</th><th>错误</th></tr>
        </thead>
        <tbody>
          <tr v-for="(d, i) in run.devices" :key="i">
            <td>{{ d.name }}</td>
            <td class="muted">
              {{ d.viewport ? `${d.viewport.width}×${d.viewport.height} @${d.deviceScaleFactor ?? 1}x` : '-' }}
              <div v-if="d.actualViewport" class="actual">
                实测 {{ d.actualViewport.width }}×{{ d.actualViewport.height }}@{{ d.actualViewport.dpr }}x
              </div>
            </td>
            <td><span class="badge" :class="d.status">{{ d.status }}</span></td>
            <td>{{ d.fpsP5 ?? '-' }}</td>
            <td>
              <a v-if="d.videoKey" :href="`/api/artifacts/${d.videoKey}`" target="_blank">下载</a>
              <span v-else class="muted">-</span>
            </td>
            <td class="muted">{{ d.error || '-' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>截图（设备墙手动捕获）</h2>
      <div class="row">
        <template v-for="(d, i) in run.devices" :key="i">
          <a v-for="(k, j) in d.screenshots" :key="j" :href="`/api/artifacts/${k}`" target="_blank">
            <img :src="`/api/artifacts/${k}`" :alt="`${d.name} 截图`" width="120" style="border-radius:6px" />
          </a>
        </template>
        <span v-if="run.devices.every(d => !d.screenshots.length)" class="muted">无截图</span>
      </div>
    </div>

    <div class="card" v-for="(d, i) in run.devices" :key="`ev-${i}`">
      <h2>{{ d.name }} · 事件</h2>
      <div class="events">
        <div v-for="(e, j) in d.events" :key="j" class="event" :class="e.level">
          <span class="muted">{{ fmt(e.ts) }}</span>
          <span class="badge">{{ e.type }}</span>
          <span>{{ e.text }}</span>
        </div>
        <span v-if="!d.events.length" class="muted">无事件</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.events { max-height: 320px; overflow: auto; }
.event { display: flex; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
.event.error { color: var(--fail); }
.event.warn { color: var(--warn); }
.actual { font-size: 11px; color: var(--warn, #d97706); }
</style>
