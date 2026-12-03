<script setup lang="ts">
// 运行详情页需要尽量宽的横向空间放大设备墙；其它页面保持 .container 的 1200px 限宽
const route = useRoute()
const isRunDetail = computed(() => /^\/runs\/[^/]+/.test(route.path))
</script>

<template>
  <div>
    <header class="topbar">
      <div class="container row" :class="{ wide: isRunDetail }" style="justify-content: space-between">
        <NuxtLink to="/" class="brand">游戏多设备测试平台 <span class="muted">MVP</span></NuxtLink>
        <nav class="row">
          <NuxtLink to="/">首页</NuxtLink>
          <NuxtLink to="/runs">运行历史</NuxtLink>
        </nav>
      </div>
    </header>
    <main class="container" :class="{ wide: isRunDetail }">
      <NuxtPage />
    </main>
  </div>
</template>

<style scoped>
.topbar { background: #fff; border-bottom: 1px solid var(--border); }
.brand { font-weight: 600; font-size: 16px; color: var(--text); }
nav a { font-size: 14px; }
nav a.router-link-active { color: var(--primary); font-weight: 500; }
/* 运行详情页放宽到 1600px（介于默认 1200px 与全宽之间），设备墙更大但不至于过高 */
.container.wide { max-width: 1600px; }
</style>
