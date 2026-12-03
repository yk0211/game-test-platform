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
    <div class="page-head">
      <div>
        <div class="page-kicker">运行队列</div>
        <h1>运行历史</h1>
        <p>每 2 秒刷新，查看排队状态与最近批次的失败窗口。</p>
      </div>
      <NuxtLink to="/" class="btn btn--secondary">发起运行</NuxtLink>
    </div>

    <dl class="stat-row">
      <div class="stat"><dt>等待启动</dt><dd>{{ (stats as any)?.pending ?? 0 }}</dd></div>
      <div class="stat"><dt>排队中</dt><dd>{{ (stats as any)?.size ?? 0 }}</dd></div>
      <div class="stat"><dt>并发上限</dt><dd>{{ (stats as any)?.concurrency ?? 10 }}</dd></div>
    </dl>

    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>运行 ID</th><th>游戏</th><th>状态</th><th>窗口</th><th>失败</th><th>创建时间</th></tr>
        </thead>
        <tbody>
          <tr v-for="r in runs" :key="r.id">
            <td class="mono"><NuxtLink :to="`/runs/${r.id}`">{{ r.id.slice(0, 18) }}…</NuxtLink></td>
            <td>{{ r.gameId }}</td>
            <td><span class="badge" :class="r.status">{{ r.status }}</span></td>
            <td class="num">{{ r.devices.length }}</td>
            <td class="num" :style="failCount(r) ? 'color:var(--danger)' : ''">{{ failCount(r) }}</td>
            <td class="muted">{{ fmt(r.createdAt) }}</td>
          </tr>
          <tr v-if="!runs?.length"><td colspan="6" class="empty">暂无运行记录</td></tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
