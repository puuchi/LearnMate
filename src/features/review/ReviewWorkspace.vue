<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ReviewCard from './ReviewCard.vue'
import { makeQueue, orderedItems, reconcileQueue, shanghaiDate } from './queue'
import { errorMessage, rpc } from '../../lib/supabase'
import { useWriteRequest } from '../../lib/useWriteRequest'
import { renderMarkdown } from '../../lib/markdown'
import type { Member, Rating, ReviewInput, RpcArgs, Space, Today, TodayItem } from '../../lib/types'

const props = defineProps<{ space: Space; role: Member; active: boolean }>()
const emit = defineEmits<{ busy: [value: boolean]; openQuestions: [] }>()
const source = ref('')
const scope = ref<'learning' | 'trial'>('learning')
const tag = ref('')
const tags = ref<string[]>([])
const picker = ref(false)
const selected = ref<string[]>([])
const today = ref<Today | null>(null)
const loading = ref(false)
const error = ref('')
const notice = ref('')
const queue = ref<string[]>([])
const skipped = ref<string[]>([])
const inRound = ref(false)
type Operation = { question: string } & (
  { name: 'space_submit'; args: ReviewInput; kind: 'review' }
  | { name: 'space_again'; args: RpcArgs<'space_again'>; kind: 'again' }
  | { name: 'space_undo'; args: RpcArgs<'space_undo'>; kind: 'undo' }
  | { name: 'space_mark_learned'; args: RpcArgs<'space_mark_learned'>; kind: 'join' }
)
let alive = true
let readRevision = 0
const write = useWriteRequest<Operation, string | null>({
  async execute(op) {
    if (op.kind === 'review') return (await rpc(op.name, op.args)).due_date
    if (op.kind === 'again') await rpc(op.name, op.args)
    else if (op.kind === 'undo') await rpc(op.name, op.args)
    else await rpc(op.name, op.args)
    return null
  },
  onAttempt() { error.value = '' },
  async onSuccess(op, dueDate) {
    if (op.kind === 'review') {
      queue.value = queue.value.filter(id => id !== op.question)
      notice.value = dueDate ? `已保存，下次复习：${dueDate}。` : '试答已记录，未加入学习，不生成复习日期。'
    } else if (op.kind === 'join') {
      end(); scope.value = 'learning'; source.value = ''; tag.value = ''
      notice.value = '已加入学习，今天待复习；先前试答不追溯计算。'
    } else notice.value = op.kind === 'undo' ? '已撤销上次评价。' : op.args.p_waiting ? '已留待再问。' : '已取消再问。'
    await loadToday()
  },
  async onRejected(_op, cause) { error.value = errorMessage(cause); await loadToday() },
  onUncertain(_op, cause) { error.value = errorMessage(cause) },
  onEffectError(cause) { error.value = `操作已确认，但页面更新失败：${errorMessage(cause)}` },
})
const { pending: operation, busy, locked } = write
const items = computed(() => today.value?.items ?? [])
const pending = computed(() => orderedItems(items.value.filter(i => i.pending && i.reason !== 'again')))
const waiting = computed(() => items.value.filter(i => i.reason === 'again' && i.can_start))
const done = computed(() => items.value.filter(i => i.completed_today && !i.pending))
const candidates = computed(() => orderedItems(items.value.filter(i => i.can_start)))
const current = computed(() => items.value.find(i => i.question_id === queue.value[0]))
const dateLabel = computed(() => today.value?.business_date ?? shanghaiDate())
const sourceName = computed(() => props.space.members.find(m => m.id === source.value)?.nickname || '全部上传人')
const reason = (item: TodayItem) => ({ new: '今天新学', due: '今天到期', overdue: '逾期', again: '稍后再练', unlearned: '未练过', completed: '今天已完成' })[item.reason]
watch(locked, value => emit('busy', value), { flush: 'sync', immediate: true })

async function loadToday() {
  if (operation.value) return false
  const revision = ++readRevision
  const sourceId = source.value
  const scopeValue = scope.value
  const tagValue = tag.value
  const previous = current.value?.question_id
  loading.value = true
  try {
    const [result, spaceTags] = await Promise.all([
      rpc('space_today', { p_space: props.space.id, p_role: props.role.id, p_source: sourceId || null, p_scope: scopeValue, p_tag: tagValue || null }),
      rpc('space_tags', { p_space: props.space.id }),
    ])
    if (!alive || revision !== readRevision || source.value !== sourceId || scope.value !== scopeValue || tag.value !== tagValue || operation.value) return false
    tags.value = spaceTags
    const dateChanged = today.value && today.value.business_date !== result.business_date
    today.value = result
    if (dateChanged) { end(); notice.value = '已跨日，题单已刷新。' }
    else {
      queue.value = reconcileQueue(queue.value, result.items)
      skipped.value = reconcileQueue(skipped.value, result.items)
      if (previous && !queue.value.includes(previous)) notice.value = '这题的状态已更新，已前进到下一题。'
    }
    selected.value = selected.value.filter(id => result.items.some(i => i.question_id === id && i.can_start))
    return true
  } catch (cause) { if (alive && revision === readRevision) error.value = errorMessage(cause); return false }
  finally { if (alive && revision === readRevision) loading.value = false }
}
watch([source, scope, tag], () => { end(); selected.value = []; today.value = null; error.value = ''; void loadToday() })
watch(() => props.active, active => { if (active && !locked.value) void loadToday() })
async function start(random = false, first?: string, chosen?: string[]) {
  if (locked.value || loading.value) return
  error.value = ''
  if (!await loadToday()) return
  queue.value = makeQueue(items.value, random, first, chosen)
  skipped.value = []
  inRound.value = queue.value.length > 0
  picker.value = false
  notice.value = ''
}
function skip() { const id = queue.value.shift(); if (id) skipped.value.push(id) }
function resumeSkipped() { queue.value = reconcileQueue(skipped.value, items.value); skipped.value = [] }
function end() { queue.value = []; skipped.value = []; inRound.value = false }
function rate(rating: Rating, waiting = false) {
  if (locked.value || !current.value || !today.value) return
  const args: ReviewInput = { p_space: props.space.id, p_role: props.role.id, p_question: current.value.question_id,
    p_rating: rating, p_seen_date: today.value.business_date, p_expected_version: current.value.version,
    p_question_version: current.value.question_version, p_request_id: crypto.randomUUID(), p_trial: current.value.is_trial, p_again: waiting }
  void write.start({ name: 'space_submit', args, kind: 'review', question: current.value.question_id })
}
function again(item: TodayItem, waiting: boolean) {
  if (locked.value || !today.value) return
  void write.start({ name: 'space_again', kind: 'again', question: item.question_id, args: {
    p_space: props.space.id, p_role: props.role.id, p_question: item.question_id, p_waiting: waiting,
    p_seen_date: today.value.business_date, p_expected_version: item.version, p_request_id: crypto.randomUUID(), p_trial: item.is_trial,
  } })
}
function undoLast() {
  if (locked.value || !today.value?.last_review) return
  const last = today.value.last_review
  void write.start({ name: 'space_undo', kind: 'undo', question: last.question_id, args: {
    p_space: props.space.id, p_role: props.role.id, p_record_id: last.record_id,
    p_expected_version: last.version, p_request_id: crypto.randomUUID(),
  } })
}
function joinItem(item: TodayItem | undefined) {
  if (locked.value || !item?.is_trial) return
  void write.start({ name: 'space_mark_learned', kind: 'join', question: item.question_id, args: {
    p_space: props.space.id, p_role: props.role.id, p_question_ids: [item.question_id], p_request_id: crypto.randomUUID(),
  } })
}
function refreshOnReturn() { if (!document.hidden && !locked.value && !loading.value && props.active) void loadToday() }
const timer = window.setInterval(() => { if (today.value && today.value.business_date !== shanghaiDate()) refreshOnReturn() }, 15_000)
onMounted(() => {
  void loadToday()
  window.addEventListener('focus', refreshOnReturn)
  document.addEventListener('visibilitychange', refreshOnReturn)
})
onUnmounted(() => {
  alive = false; readRevision++; clearInterval(timer); emit('busy', false)
  window.removeEventListener('focus', refreshOnReturn)
  document.removeEventListener('visibilitychange', refreshOnReturn)
})
defineExpose({ refresh: loadToday })
</script>

<template>
  <template v-if="active">
    <div class="section-heading"><div><p class="eyebrow">{{ dateLabel }} · 上海日期</p><h1>今日复习</h1><strong>答题人：{{ role.nickname }}</strong></div><button class="text-button" :disabled="locked || loading" @click="loadToday">{{ loading ? '读取中…' : '刷新题单' }}</button></div>
    <div class="review-toolbar">
      <label>题目范围<select v-model="scope" :disabled="locked || loading"><option value="learning">我的学习清单</option><option value="trial">试答未加入的题</option></select></label>
      <label>上传人<select v-model="source" :disabled="locked || loading"><option value="">全部上传人</option><option v-for="member in space.members" :key="member.id" :value="member.id">{{ member.nickname }}上传的题</option></select></label>
      <label>标签<select v-model="tag" :disabled="locked || loading"><option value="">全部标签</option><option v-for="name in tags" :key="name" :value="name">{{ name }}</option></select></label>
      <span>待复习 {{ pending.length }} · 已完成 {{ done.length }} · 留待再问 {{ waiting.length }}</span>
    </div>
    <div class="actions"><button v-if="waiting.length" class="secondary" :disabled="locked || loading" @click="start(true, undefined, waiting.map(item => item.question_id))">只练留待再问 · {{ waiting.length }} 题</button><button v-if="current?.is_trial" class="secondary" :disabled="locked" @click="joinItem(current)">加入我的学习清单</button></div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div v-if="operation" class="notice" role="status">正在保存{{ role.nickname }}的操作。<button class="primary" :disabled="busy" @click="write.retry">{{ busy ? '保存中…' : '重试保存' }}</button></div>
    <div v-if="notice || today?.last_review" class="status-line" role="status"><span>{{ notice }}</span><button v-if="today?.last_review" class="text-button" :disabled="locked" @click="undoLast">撤销上次评价</button></div>
    <section v-if="picker" class="panel picker-panel">
      <div class="section-heading"><h2>选题 · {{ sourceName }}</h2><button class="text-button" :disabled="locked" @click="picker = false">关闭选题</button></div>
      <p v-if="!candidates.length">暂无可练题目</p>
      <div v-for="item in candidates" :key="item.question_id" class="pick-row"><input v-model="selected" type="checkbox" :value="item.question_id" :aria-label="`选择 ${item.title}`" :disabled="locked" /><button class="text-button" :disabled="locked || loading" @click="start(false, item.question_id)">{{ item.title }}</button><small class="muted">{{ reason(item) }}</small></div>
      <button class="primary" :disabled="!selected.length || locked || loading" @click="start(true, undefined, [...selected])">随机练选中的 {{ selected.length }} 题</button>
    </section>
    <div class="review-layout">
      <aside class="panel queue-panel">
        <div class="queue-header"><h2>{{ scope === 'trial' ? '试答候选' : '我的学习清单' }}</h2><button class="text-button" :disabled="locked || loading" @click="picker = !picker">选题</button></div>
        <p v-if="!pending.length" class="queue-empty">暂无待复习题目</p>
        <div v-for="item in pending" :key="item.question_id" class="queue-row"><button class="queue-item" :class="{ current: current?.question_id === item.question_id }" :disabled="locked || loading" @click="start(false, item.question_id)"><span class="queue-dot" aria-hidden="true"></span><span><strong>{{ item.title }}</strong><small>{{ reason(item) }}</small></span></button></div>
        <details v-if="done.length" class="completed"><summary>已完成 · {{ done.length }}</summary><div v-for="item in done" :key="item.question_id" class="done-item"><details><summary>{{ item.title }}</summary><div class="markdown" v-html="renderMarkdown(item.answer_markdown)"></div></details><button class="text-button" :disabled="locked" @click="again(item, item.practice_again_on !== dateLabel)">{{ item.practice_again_on === dateLabel ? '取消再问' : '留待再问' }}</button><button v-if="item.is_trial" class="text-button" :disabled="locked" @click="joinItem(item)">加入我的学习清单</button></div></details>
      </aside>
      <ReviewCard v-if="current && inRound" :key="`${dateLabel}:${current.question_id}:${current.version}:${current.question_version}`" :item="current" :learner-name="role.nickname" :busy="busy" :uncertain="!!operation" @rate="rate" @skip="skip" />
      <section v-else class="panel start-panel">
        <template v-if="inRound && skipped.length"><h2>{{ skipped.length }} 道题已跳过</h2><button class="primary" :disabled="locked" @click="resumeSkipped">复习跳过的题</button><button class="text-button" :disabled="locked" @click="end">结束本轮</button></template>
        <template v-else-if="pending.length"><h2>{{ pending.length }} 道题待复习</h2><button class="primary start-button" :disabled="loading || locked" @click="start()">开始复习 · {{ pending.length }} 题</button><button class="text-button" :disabled="loading || locked" @click="start(true)">随机开始</button></template>
        <template v-else><h2>{{ loading ? '正在读取题单…' : done.length ? '今日复习已完成' : '暂无待复习题目' }}</h2><button class="secondary" :disabled="loading || locked" @click="picker = true">选择题目练习</button><button class="text-button" :disabled="locked" @click="emit('openQuestions')">题库</button></template>
      </section>
    </div>
    <div v-if="inRound" class="review-footnote"><button class="text-button" :disabled="locked" @click="end">回到题单</button></div>
  </template>
</template>
