<script setup lang="ts">
// 运行详情页需要更宽的横向空间放大设备墙；其它页面保持 1280px 控制台宽度
const route = useRoute()
const isLogin = computed(() => route.path === '/login')
const isRunDetail = computed(() => /^\/runs\/[^/]+/.test(route.path))
const navOpen = ref(false)

const user = useAuthUser()
watch(() => route.fullPath, () => { navOpen.value = false })

async function logout() {
  await $fetch('/api/auth/logout', { method: 'POST' })
  user.value = null
  navOpen.value = false
  await navigateTo('/login')
}
</script>

<template>
  <div>
    <header v-if="!isLogin" class="nav nav--centre" :class="{ 'is-open': navOpen }">
      <div class="wrap nav__bar">
        <a class="skip-link" href="#top">跳转到内容</a>
        <NuxtLink to="/" class="nav__logo" @click="navOpen = false">
          <span class="mark mark--initial" aria-hidden="true">G</span>
          <span>游戏多设备测试平台</span>
        </NuxtLink>

        <nav class="nav__links" aria-label="主导航">
          <NuxtLink to="/" class="nav__link" @click="navOpen = false">发起运行</NuxtLink>
          <NuxtLink to="/runs" class="nav__link" @click="navOpen = false">运行历史</NuxtLink>
          <NuxtLink v-if="user?.role === 'admin'" to="/games/manage" class="nav__link" @click="navOpen = false">游戏管理</NuxtLink>
          <NuxtLink v-if="user?.role === 'admin'" to="/users/manage" class="nav__link" @click="navOpen = false">成员管理</NuxtLink>
        </nav>

        <div class="nav__actions">
          <span v-if="user" class="nav__user">{{ user.username }}</span>
          <button v-if="user" class="btn btn--secondary btn--sm" @click="logout">登出</button>
        </div>

        <button
          class="nav__toggle"
          :aria-expanded="navOpen"
          :aria-label="navOpen ? '关闭菜单' : '打开菜单'"
          @click="navOpen = !navOpen"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <path d="M4 8h16M4 16h16" />
          </svg>
        </button>
      </div>
    </header>

    <main
      id="top"
      class="app-main"
      :class="isLogin ? undefined : { container: true, wide: isRunDetail }"
    >
      <NuxtPage />
    </main>
  </div>
</template>
