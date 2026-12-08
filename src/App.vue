<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import Workspace from './Workspace.vue'
import { errorMessage, rpc, supabase } from './lib/supabase'
import type { Space } from './lib/types'

const space = ref<Space | null>(null)
const roleId = ref('')
const page = ref<'review' | 'library' | 'calendar'>('review')
const loading = ref(false)
const error = ref('')
const locked = ref(false)
let revision = 0
let alive = true
let connectionHash = ''
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
function expiredSession(cause: unknown) {
  if (!cause || typeof cause !== 'object') return false
  const code = 'code' in cause ? String(cause.code) : ''
  const name = 'name' in cause ? String(cause.name) : ''
  return /^(refresh_token_not_found|refresh_token_already_used|session_not_found|bad_jwt|jwt_expired)$/.test(code) || name === 'AuthSessionMissingError'
}
function stored(key: string) { try { return localStorage.getItem(key) || '' } catch { return '' } }
function remember(key: string, value: string) { try { localStorage.setItem(key, value) } catch { /* 无存储权限仍可使用 */ } }
function setPage(value: 'review' | 'library' | 'calendar') {
  page.value = value
  if (space.value) remember(`duo.page.${space.value.id}`, value)
}
function choose(id: string) {
  if (locked.value || !space.value?.members.some(m => m.id === id)) return
  roleId.value = id
  remember(`duo.role.${space.value.id}`, id)
}
async function connect() {
  if (!supabase || locked.value) return
  connectionHash = location.hash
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
    if (existing.error && !expiredSession(existing.error)) throw existing.error
    if (existing.error) await supabase.auth.signOut({ scope: 'local' })
    if (!existing.data.session || existing.error) {
      const result = await supabase.auth.signInAnonymously()
      if (result.error) throw result.error
    }
    const result = key ? await rpc('space_open', { p_key: key }) : await rpc('space_context', { p_space: savedSpace })
    if (!alive || current !== revision) return
    if (!result.members.length) throw new Error('空间尚未配置成员。')
    const savedPage = stored(`duo.page.${result.id}`)
    page.value = savedPage === 'library' || savedPage === 'calendar' ? savedPage : 'review'
    space.value = result
    remember('duo.space', result.id)
    const savedRole = stored(`duo.role.${result.id}`)
    roleId.value = result.members.some(m => m.id === savedRole) ? savedRole : result.members[0]!.id
    remember(`duo.role.${result.id}`, roleId.value)
  } catch (cause) { if (alive && current === revision) error.value = errorMessage(cause) }
  finally { if (alive && current === revision) loading.value = false }
}
function changedLink() { if (!locked.value && location.hash !== connectionHash) void connect() }
const subscription = supabase?.auth.onAuthStateChange(event => {
  // getSession 恢复旧凭据时也会发出 SIGNED_OUT；不能取消正在执行的连接，
  // 否则 finally 无法清掉 loading，页面会永远停在“正在打开空间”。
  if (event === 'SIGNED_OUT' && alive && !loading.value && !locked.value) {
    revision++
    space.value = null
    roleId.value = ''
    loading.value = false
    error.value = '空间会话已失效，请重新打开私密链接。'
    if (new URLSearchParams(location.hash.slice(1)).get('space')) {
      clearTimeout(reconnectTimer)
      // 离开 SDK 的会话回调后再连接，避免重入认证锁。
      reconnectTimer = setTimeout(() => { if (alive && !loading.value && !locked.value) void connect() }, 0)
    }
  }
})
onMounted(() => { void connect(); window.addEventListener('hashchange', changedLink) })
onUnmounted(() => { alive = false; revision++; clearTimeout(reconnectTimer); subscription?.data.subscription.unsubscribe(); window.removeEventListener('hashchange', changedLink) })
</script>

<template>
  <Workspace v-if="space && space.members.some(m => m.id === roleId)" :key="`${space.id}:${roleId}`" :space="space" :role="space.members.find(m => m.id === roleId)!" :initial-page="page" @page-change="setPage" @switch-role="choose" @busy="locked = $event" />
  <main v-else class="welcome auth-page">
    <header class="welcome-header"><a class="brand" href="/">双人学习</a></header>
    <div class="welcome-grid">
      <section v-if="!supabase" class="login-panel setup-panel"><h1>后端未配置</h1><p>请设置 Supabase 公开 URL 和客户端密钥后重启。</p><p class="notice">不要使用管理员密钥。</p></section>
      <section v-else class="login-panel"><h1>{{ loading ? '正在打开空间…' : '打开空间' }}</h1><p v-if="error" class="error" role="alert">{{ error }}</p><button v-if="!loading" class="primary" @click="connect">重新连接</button></section>
    </div>
  </main>
</template>
