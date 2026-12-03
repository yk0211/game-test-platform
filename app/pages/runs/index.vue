<script setup lang="ts">
import type { RunRecord } from '#shared/types'

const { data: runs, refresh } = await useFetch<RunRecord[]>('/api/runs')
const { data: stats } = await useFetch('/api/runs/stats')

const timer = setInterval(() => refresh(), 2000)
onUnmounted(() => clearInterval(timer))

const fmt = (ts: number) => new Date(ts).toLocaleString()
const failCount = (r: RunRecord) => r.devices.filter(d => d.status === 'failed').length
</script>

<template>
  <div>
    <div class="row" style="justify-content: space-between">
      <h1>运行历史</h1>
      <span class="muted">队列：{{ (stats as any)?.pending ?? 0 }} 等待 / {{(stats as any)?.size ?? 0}} 排队 · 并发上限 {{ (stats as any)?.concurrency ?? 10 }}</span>
    </div>

    <div class="card">
      <table>
        <thead>
          <tr><th>运行 ID</th><th>游戏</th><th>状态</th><th>设备</th><th>失败</th><th>时间</th></tr>
        </thead>
        <tbody>
          <tr v-for="r in runs" :key="r.id">
            <td><NuxtLink :to="`/runs/${r.id}`">{{ r.id.slice(0, 18) }}…</NuxtLink></td>
            <td>{{ r.gameId }}</td>
            <td><span class="badge" :class="r.status">{{ r.status }}</span></td>
            <td>{{ r.devices.length }}</td>
            <td>{{ failCount(r) }}</td>
            <td class="muted">{{ fmt(r.createdAt) }}</td>
          </tr>
          <tr v-if="!runs?.length"><td colspan="6" class="muted">暂无运行记录</td></tr>
        </tbody>
      </table>
    </div>

    <NuxtLink to="/">← 发起运行</NuxtLink>
  </div>
</template>
