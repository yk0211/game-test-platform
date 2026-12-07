<script setup lang="ts">
/**
 * 兼容旧链接 /runs/:id/logs：直接重定向到运行详情页的「日志」tab。
 * 日志内容现在统一由运行详情页内的 LogViewer 渲染，不再单独成页。
 */
const route = useRoute()
const id = computed(() => String(route.params.id))
await navigateTo(`/runs/${id.value}?view=logs`, { replace: true })
</script>

<template>
  <div />
</template>
