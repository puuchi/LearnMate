<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { errorMessage, noteConnectionConfig, rpc } from '../../lib/supabase'
import { useWriteRequest } from '../../lib/useWriteRequest'
import type { Member, RpcArgs, RpcResult, Space } from '../../lib/types'
const props = defineProps<{ space: Space; role: Member }>()
const emit = defineEmits<{ close: []; changed: []; busy: [value: boolean] }>()
const connections = ref<RpcResult<'space_note_connections'>>([]), conflicts = ref<RpcResult<'space_note_conflicts'>>([])
const kind = ref<'obsidian' | 'yuque'>('obsidian'), label = ref(''), configuration = ref(''), error = ref(''), notice = ref('')
const currentConnections = computed(() => connections.value.filter(item => item.member_id === props.role.id))
const currentConflicts = computed(() => conflicts.value.filter(item => item.member_id === props.role.id))
const loading = ref(false)
let readRevision = 0
type Command = { kind: 'create'; payload: RpcArgs<'space_create_note_connection'> }
  | { kind: 'revoke'; payload: RpcArgs<'space_revoke_note_connection'> }
  | { kind: 'resolve'; payload: RpcArgs<'space_resolve_note_conflict'> }
async function load() {
  const current = ++readRevision
  loading.value = true
  try {
    const [nextConnections, nextConflicts] = await Promise.all([rpc('space_note_connections', { p_space: props.space.id }), rpc('space_note_conflicts', { p_space: props.space.id })])
    if (current !== readRevision) return
    connections.value = nextConnections; conflicts.value = nextConflicts
  }
  catch (cause) { if (current === readRevision) error.value = errorMessage(cause) }
  finally { if (current === readRevision) loading.value = false }
}
const write = useWriteRequest<Command, void>({
  async execute(command) {
    if (command.kind === 'create') await rpc('space_create_note_connection', command.payload)
    if (command.kind === 'revoke') await rpc('space_revoke_note_connection', command.payload)
    if (command.kind === 'resolve') await rpc('space_resolve_note_conflict', command.payload)
  },
  onAttempt() { error.value = ''; notice.value = '' },
  async onSuccess(command) {
    if (command.kind === 'create') {
      if (command.payload.p_member === props.role.id) { configuration.value = noteConnectionConfig(command.payload.p_token); notice.value = '连接已创建。把配置粘贴到插件中，随后关闭此页。' }
    }
    else { notice.value = command.kind === 'resolve' ? '已处理，复习进度保留。' : '连接已解除。'; emit('changed') }
    await load()
  },
  async onRejected(_command, cause) { error.value = errorMessage(cause); await load() },
  onUncertain(_command, cause) { error.value = errorMessage(cause) },
  onEffectError(cause) { error.value = '操作已完成，读取结果失败：' + errorMessage(cause) },
})
watch(write.locked, value => emit('busy', value), { immediate: true, flush: 'sync' })
function create() {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
  void write.start({ kind: 'create', payload: { p_space: props.space.id, p_member: props.role.id, p_kind: kind.value,
    p_label: label.value.trim() || (kind.value === 'obsidian' ? 'Obsidian 面试题' : '语雀面试题'), p_token: token, p_request_id: crypto.randomUUID() } })
}
function resolve(item: typeof conflicts.value[number], choice: 'source' | 'system' | 'separate') {
  void write.start({ kind: 'resolve', payload: { p_space: props.space.id, p_conflict: item.id, p_choice: choice, p_expected_version: item.question_version, p_request_id: crypto.randomUUID() } })
}
async function copy() {
  try { await navigator.clipboard.writeText(configuration.value); notice.value = '配置已复制。请粘贴到插件的连接设置中。' }
  catch { error.value = '复制未完成，请选中下方配置手动复制。' }
}
onMounted(load)
watch(() => `${props.space.id}:${props.role.id}`, () => {
  configuration.value = ''; label.value = ''; error.value = ''; notice.value = ''
  connections.value = []; conflicts.value = []
  void load()
})
onUnmounted(() => { readRevision++ })
</script>

<template>
  <section class="note-connections" aria-label="连接笔记">
    <div class="library-pane-head"><h2>连接笔记</h2><button :disabled="write.locked.value" @click="emit('close')">返回</button></div>
    <p class="library-muted">为当前成员创建笔记连接。在笔记里点一下发送，再次发送更新原题。</p>
    <p v-if="error" class="library-message is-error" role="alert">{{ error }} <button v-if="write.pending.value && !write.busy.value" @click="write.retry()">重试原操作</button></p>
    <p v-if="notice" class="library-message" role="status">{{ notice }}</p>
    <form class="library-editor" @submit.prevent="create">
      <label>笔记软件<select v-model="kind" :disabled="write.locked.value"><option value="obsidian">Obsidian</option><option value="yuque">语雀网页版</option></select></label>
      <label>连接名称 <span>可选</span><input v-model="label" maxlength="100" placeholder="例如：我的电脑" :disabled="write.locked.value" /></label>
      <button class="library-primary" :disabled="write.locked.value">生成连接配置</button>
    </form>
    <div v-if="configuration" class="note-config"><label>连接配置<textarea :value="configuration" rows="5" readonly aria-label="连接配置" spellcheck="false"></textarea></label><button class="library-secondary" @click="copy">复制配置</button><p class="library-muted">配置仅在本次显示，可在下方解除对应连接。</p></div>
    <div class="note-downloads"><a href="/integrations/learnmate-obsidian.zip" download>下载 Obsidian 插件</a><a href="/integrations/learnmate-yuque.zip" download>下载语雀浏览器扩展</a><a href="/integrations/install.html" target="_blank" rel="noopener">安装说明</a></div>
    <section><h3>已连接</h3><p v-if="!currentConnections.length" class="library-muted">{{ loading ? '正在读取…' : '还没有连接' }}</p><div v-for="connection in currentConnections" :key="connection.id" class="note-connection-row"><span>{{ connection.label }} <small v-if="connection.revoked">已解除</small></span><button v-if="!connection.revoked" class="library-secondary" :disabled="write.locked.value" @click="write.start({ kind: 'revoke', payload: { p_space: space.id, p_connection: connection.id } })">解除连接</button></div></section>
    <section><div class="library-pane-head"><h3>待处理 · {{ currentConflicts.length }}</h3><button :disabled="write.locked.value || loading" @click="load">刷新</button></div>
      <p v-if="!currentConflicts.length" class="library-muted">没有需要选择的版本。</p>
      <article v-for="item in currentConflicts" :key="item.id" class="note-conflict"><h4>{{ item.incoming_title }}</h4><p class="library-muted">{{ item.duplicate ? '题库中有同名题，请确认是否为同一道题。' : '内容版本有变化，请对照后选择保留版本。' }}</p>
        <div class="note-version-grid"><details><summary>系统版本：{{ item.title }}</summary><pre>{{ item.answer || '暂无答案' }}</pre></details><details><summary>笔记版本：{{ item.incoming_title }}</summary><pre>{{ item.incoming_answer || '暂无答案' }}</pre></details></div>
        <div class="note-resolve"><button class="library-secondary" :disabled="write.locked.value" @click="resolve(item, 'system')">{{ item.duplicate ? '关联并保留系统版本' : '保留系统版本' }}</button><button class="library-primary" :disabled="write.locked.value" @click="resolve(item, 'source')">{{ item.duplicate ? '关联并采用笔记版本' : '采用笔记版本' }}</button><button v-if="item.duplicate" class="library-secondary" :disabled="write.locked.value" @click="resolve(item, 'separate')">保存为不同题目</button></div>
      </article>
    </section>
  </section>
</template>

<style scoped>
.note-connections{display:flex;flex-direction:column;gap:20px;min-width:0;flex:0 0 auto}.note-connections h3,.note-connections h4{margin:0 0 10px}.note-connections .library-editor{flex:0 0 auto;min-height:auto}.note-connections select,.note-config textarea{display:block;width:100%;margin-top:7px;padding:10px 12px;border:1px solid #d9e3dc;border-radius:8px;background:#fff;color:#26352f}.note-config{display:grid;gap:10px}.note-config textarea{resize:vertical;overflow-wrap:anywhere}.note-config button{justify-self:start}.note-downloads{display:flex;flex-wrap:wrap;gap:12px;font-size:13px}.note-downloads a{color:#30695d;text-underline-offset:3px}.note-connection-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #e0e9e3;font-size:13px}.note-connection-row small{color:#6b746e}.note-conflict{padding:16px 0;border-top:1px solid #dfe5e2}.note-version-grid{display:grid;gap:12px;margin:12px 0}.note-version-grid summary{cursor:pointer;font-size:13px}.note-version-grid pre{white-space:pre-wrap;overflow-wrap:anywhere;font-family:inherit;font-size:13px;line-height:1.7;max-height:260px;overflow:auto;background:#f3f8f5;padding:12px;border-radius:8px}.note-resolve{display:flex;flex-wrap:wrap;gap:8px}.note-connections button:focus-visible,.note-connections a:focus-visible,.note-connections summary:focus-visible{outline:2px solid #30695d;outline-offset:3px}
</style>
