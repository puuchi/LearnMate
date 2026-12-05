<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import Workspace from './Workspace.vue'
import { errorMessage, rpc, supabase } from './lib/supabase'
import type { Space } from './lib/types'

const space = ref<Space | null>(null)
const roleId = ref('')
const loading = ref(false)
const error = ref('')
const locked = ref(false)
let revision = 0
let alive = true
function stored(key: string) { try { return localStorage.getItem(key) || '' } catch { return '' } }
function remember(key: string, value: string) { try { localStorage.setItem(key, value) } catch { /* 无存储权限仍可使用 */ } }
function choose(id: string) {
  if (locked.value || !space.value?.members.some(m => m.id === id)) return
  roleId.value = id
  remember(`duo.role.${space.value.id}`, id)
}
async function connect() {
  if (!supabase || locked.value) return
  const current = ++revision
  loading.value = true
  error.value = ''
  space.value = null
  roleId.value = ''
  try {
    const key = new URLSearchParams(location.hash.slice(1)).get('space')
    const savedSpace = stored('duo.space')
    if (!key && !savedSpace) throw new Error('请使用私密空间链接打开。')
    const existing = await supabase.auth.getSession()
    if (existing.error) throw existing.error
    if (!existing.data.session) {
      const result = await supabase.auth.signInAnonymously()
      if (result.error) throw result.error
    }
    const result = key ? await rpc<Space>('space_open', { p_key: key }) : await rpc<Space>('space_context', { p_space: savedSpace })
    if (!alive || current !== revision) return
    if (result.members.length !== 2) throw new Error('空间须配置两个角色。')
    space.value = result
    remember('duo.space', result.id)
    const savedRole = stored(`duo.role.${result.id}`)
    if (result.members.some(m => m.id === savedRole)) roleId.value = savedRole
  } catch (cause) { if (alive && current === revision) error.value = errorMessage(cause) }
  finally { if (alive && current === revision) loading.value = false }
}
function changedLink() { if (!locked.value) void connect() }
const subscription = supabase?.auth.onAuthStateChange(event => {
  if (event === 'SIGNED_OUT') {
    revision++
    space.value = null
    roleId.value = ''
    error.value = '空间会话已失效，请重新打开私密链接。'
  }
})
onMounted(() => { void connect(); window.addEventListener('hashchange', changedLink) })
onUnmounted(() => { alive = false; revision++; subscription?.data.subscription.unsubscribe(); window.removeEventListener('hashchange', changedLink) })
</script>

<template>
  <Workspace v-if="space && space.members.some(m => m.id === roleId)" :key="`${space.id}:${roleId}`" :space="space" :role="space.members.find(m => m.id === roleId)!" @switch-role="choose" @busy="locked = $event" />
  <main v-else class="welcome auth-page">
    <header class="welcome-header"><a class="brand" href="/">双人学习</a></header>
    <div class="welcome-grid">
      <section v-if="!supabase" class="login-panel setup-panel"><h1>后端未配置</h1><p>请设置 Supabase 公开 URL 和客户端密钥后重启。</p><p class="notice">不要使用管理员密钥。</p></section>
      <section v-else-if="space" class="login-panel role-picker"><h1>选择角色</h1><button v-for="member in space.members" :key="member.id" class="secondary" @click="choose(member.id)">{{ member.nickname }}</button></section>
      <section v-else class="login-panel"><h1>{{ loading ? '正在打开空间…' : '打开空间' }}</h1><p v-if="error" class="error" role="alert">{{ error }}</p><button v-if="!loading" class="primary" @click="connect">重新连接</button></section>
    </div>
  </main>
</template>
