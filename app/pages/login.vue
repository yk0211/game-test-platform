<script setup lang="ts">
definePageMeta({ layout: false })

const username = ref('admin')
const password = ref('')
const error = ref('')
const loading = ref(false)
const route = useRoute()

async function submit() {
  if (!username.value || !password.value) {
    error.value = '请输入账号和密码'
    return
  }
  loading.value = true
  error.value = ''
  try {
    const logged = await $fetch<any>('/api/auth/login', {
      method: 'POST',
      body: { username: username.value, password: password.value },
    })
    // 立刻写入全局用户态，跳转后顶栏/管理入口无需等守卫再请求
    useAuthUser().value = logged
    const redirect = String(route.query.redirect || '/')
    await navigateTo(redirect, { replace: true })
  } catch (err: any) {
    error.value = err.data?.statusMessage || err.message || '登录失败'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <h1>游戏多设备测试平台</h1>
      <p class="sub">请登录后使用</p>

      <div class="field">
        <label for="login-user">账号</label>
        <input id="login-user" v-model="username" autocomplete="username" placeholder="用户名" />
      </div>

      <div class="field">
        <label for="login-pass">密码</label>
        <input
          id="login-pass"
          v-model="password"
          type="password"
          autocomplete="current-password"
          placeholder="密码"
          @keyup.enter="submit"
        />
      </div>

      <p v-if="error" class="notice" role="alert">{{ error }}</p>

      <button type="submit" class="btn btn--primary btn--block" :disabled="loading">
        {{ loading ? '登录中…' : '登录' }}
      </button>
    </form>
  </div>
</template>
