<script setup lang="ts">
import type { UserPublic, UserRole } from '#shared/types'

definePageMeta({ middleware: async () => {
  const user: any = await useRequestFetch()('/api/auth/me').catch(() => null)
  if (user?.role !== 'admin') return navigateTo('/')
} })

const { data: users, refresh } = await useFetch<UserPublic[]>('/api/users')
const newUser = reactive({ username: '', password: '', role: 'member' as UserRole })
const toast = ref('')
const busy = ref(false)

async function add() {
  if (!newUser.username || !newUser.password) {
    toast.value = '账号和密码必填'
    return
  }
  busy.value = true
  toast.value = ''
  try {
    await $fetch('/api/users', { method: 'POST', body: { ...newUser } })
    Object.assign(newUser, { username: '', password: '', role: 'member' })
    await refresh()
  } catch (err: any) {
    toast.value = err.data?.statusMessage || err.message
  } finally {
    busy.value = false
  }
}

async function remove(u: UserPublic) {
  if (!confirm(`删除成员「${u.username}」？该成员的运行记录会保留但无法再访问。`)) return
  toast.value = ''
  try {
    await $fetch(`/api/users/${u.id}`, { method: 'DELETE' })
    await refresh()
  } catch (err: any) {
    toast.value = err.data?.statusMessage || err.message
  }
}
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <div class="page-kicker">访问控制</div>
        <h1>成员管理</h1>
        <p>仅管理员可用。成员可管理自己的游戏/用例/设备、创建运行实例，并查看自己的运行记录。</p>
      </div>
      <NuxtLink to="/" class="btn btn--secondary btn--sm">返回发起运行</NuxtLink>
    </div>

    <p v-if="toast" class="notice" role="alert">{{ toast }}</p>

    <div class="card card--rail">
      <div class="card__head"><h2>新增成员</h2></div>
      <div class="form-grid">
        <div class="field">
          <label for="u-name">账号</label>
          <input id="u-name" v-model="newUser.username" placeholder="用户名" autocomplete="off" />
        </div>
        <div class="field">
          <label for="u-pass">密码</label>
          <input id="u-pass" v-model="newUser.password" type="password" placeholder="至少 6 位" autocomplete="new-password" />
        </div>
        <div class="field">
          <label for="u-role">角色</label>
          <select id="u-role" v-model="newUser.role">
            <option value="member">成员</option>
            <option value="admin">管理员</option>
          </select>
        </div>
      </div>
      <div class="card__foot">
        <button class="btn btn--primary" :disabled="busy" @click="add">{{ busy ? '添加中…' : '添加成员' }}</button>
      </div>
    </div>

    <div class="card">
      <div class="card__head"><h2>成员列表</h2><span class="muted mono">{{ users?.length || 0 }}</span></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>账号</th><th>角色</th><th>创建时间</th><th></th></tr></thead>
          <tbody>
            <tr v-for="u in users || []" :key="u.id">
              <td>{{ u.username }}</td>
              <td><span class="badge" :class="u.role === 'admin' ? 'success' : ''">{{ u.role === 'admin' ? '管理员' : '成员' }}</span></td>
              <td class="muted">{{ new Date(u.createdAt).toLocaleString() }}</td>
              <td><button class="btn btn--secondary btn--sm" @click="remove(u)">删除</button></td>
            </tr>
            <tr v-if="!users?.length"><td colspan="4" class="empty">暂无成员</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
