<script setup lang="ts">
import type { RunRecord } from '#shared/types'

/** 汇总报告：设备对比、失败原因、截图/录屏链接、事件时间线 */
const props = defineProps<{ run: RunRecord }>()

const failedCount = computed(() => props.run.devices.filter(d => d.status === 'failed').length)
const fmt = (ts?: number) => ts ? new Date(ts).toLocaleTimeString() : '-'
</script>

<template>
  <div>
    <div class="card card--rail">
      <div class="card__head"><h2>运行汇总</h2></div>
      <div class="row">
        <span class="badge" :class="run.status">{{ run.status }}</span>
        <span class="muted">窗口 {{ run.devices.length }} · 失败 {{ failedCount }} · 结束于 {{ fmt(run.finishedAt) }}</span>
      </div>
      <p v-if="run.error" class="notice">{{ run.error }}</p>
    </div>

    <div class="card">
      <div class="card__head"><h2>设备对比</h2></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>设备</th><th>视口 / DPR</th><th>状态</th><th>FPS p5</th><th>录屏</th><th>错误</th></tr>
          </thead>
          <tbody>
            <tr v-for="(d, i) in run.devices" :key="i">
              <td>{{ d.name }}</td>
              <td class="muted mono">
                {{ d.viewport ? `${d.viewport.width}×${d.viewport.height} @${d.deviceScaleFactor ?? 1}x` : '-' }}
                <div v-if="d.actualViewport" class="actual">
                  实测 {{ d.actualViewport.width }}×{{ d.actualViewport.height }}@{{ d.actualViewport.dpr }}x
                </div>
              </td>
              <td><span class="badge" :class="d.status">{{ d.status }}</span></td>
              <td class="num">{{ d.fpsP5 ?? '-' }}</td>
              <td>
                <a v-if="d.videoKey" :href="`/api/artifacts/${d.videoKey}#t=0`" target="_blank" rel="noopener">下载录屏</a>
                <span v-else class="muted">-</span>
              </td>
              <td class="muted">{{ d.error || '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card__head"><h2>手动截图</h2><span class="muted">设备墙捕获</span></div>
      <div class="shots">
        <template v-for="(d, i) in run.devices" :key="i">
          <a v-for="(k, j) in d.screenshots" :key="j" :href="`/api/artifacts/${k}`" target="_blank" rel="noopener" :aria-label="`${d.name} 截图`">
            <img :src="`/api/artifacts/${k}`" :alt="`${d.name} 截图`" />
          </a>
        </template>
        <span v-if="run.devices.every(d => !d.screenshots.length)" class="empty">无截图</span>
      </div>
    </div>

    <div class="card" v-for="(d, i) in run.devices" :key="`ev-${i}`">
      <div class="card__head"><h2>{{ d.name }} · 事件</h2><span class="muted mono">{{ d.events.length }}</span></div>
      <div class="events">
        <div v-for="(e, j) in d.events" :key="j" class="event" :class="e.level">
          <span class="muted mono">{{ fmt(e.ts) }}</span>
          <span class="badge">{{ e.type }}</span>
          <span>{{ e.text }}</span>
        </div>
        <span v-if="!d.events.length" class="empty">无事件</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.actual { font-size: 11px; color: var(--warn); }
</style>
