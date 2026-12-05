<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ReviewCard from './features/review/ReviewCard.vue'
import QuestionLibrary from './features/questions/QuestionLibrary.vue'
import StudyCalendar from './features/calendar/StudyCalendar.vue'
import { makeQueue, orderedItems, reconcileQueue, shanghaiDate } from './features/review/queue'
import { errorMessage, isUncertain, rpc } from './lib/supabase'
import { renderMarkdown } from './lib/markdown'
import type { Member, Rating, ReviewInput, RpcArgs, Space, Today, TodayItem } from './lib/types'

const props = defineProps<{ space: Space; role: Member }>()
const emit = defineEmits<{ switchRole: [id: string]; busy: [value: boolean] }>()
const page = ref<'review' | 'questions' | 'calendar'>('review')
const source = ref(props.role.id)
const picker = ref(false)
const selected = ref<string[]>([])
const today = ref<Today | null>(null)
const loading = ref(false)
const busy = ref(false)
const featureBusy = ref(false)
const error = ref('')
const notice = ref('')
const queue = ref<string[]>([])
const skipped = ref<string[]>([])
const inRound = ref(false)
type Operation = { question: string } & (
  { name: 'space_submit'; args: ReviewInput; kind: 'review' }
  | { name: 'space_again'; args: RpcArgs<'space_again'>; kind: 'again' }
  | { name: 'space_undo'; args: RpcArgs<'space_undo'>; kind: 'undo' }
)
const operation = ref<Operation | null>(null)
let alive = true
let readRevision = 0
const partner = computed(() => props.space.members.find(m => m.id !== props.role.id)!)
const items = computed(() => today.value?.items ?? [])
const pending = computed(() => orderedItems(items.value.filter(i => i.pending)))
const done = computed(() => items.value.filter(i => i.completed_today && !i.pending))
const candidates = computed(() => orderedItems(items.value.filter(i => i.can_start)))
const current = computed(() => items.value.find(i => i.question_id === queue.value[0]))
const locked = computed(() => busy.value || featureBusy.value || !!operation.value)
const activeFeature = computed(() => page.value === 'calendar' ? StudyCalendar : QuestionLibrary)
const dateLabel = computed(() => today.value?.business_date ?? shanghaiDate())
const sourceName = computed(() => props.space.members.find(m => m.id === source.value)?.nickname || '')
const reason = (item: TodayItem) => ({ new: '今天新学', due: '今天到期', overdue: '逾期', again: '稍后再练', unlearned: '未练过', completed: '今天已完成' })[item.reason]
watch(locked, value => emit('busy', value), { flush: 'sync', immediate: true })

async function loadToday() {
  if (operation.value) return false
  const revision = ++readRevision
  const sourceId = source.value
  const previous = current.value?.question_id
  loading.value = true
  try {
    const result = await rpc('space_today', { p_space: props.space.id, p_role: props.role.id, p_source: sourceId })
    if (!alive || revision !== readRevision || source.value !== sourceId || operation.value) return false
    const dateChanged = today.value && today.value.business_date !== result.business_date
    today.value = result
    if (dateChanged) {
      end()
      notice.value = '已跨日，题单已刷新。'
    } else {
      queue.value = reconcileQueue(queue.value, result.items)
      skipped.value = reconcileQueue(skipped.value, result.items)
      if (previous && !queue.value.includes(previous)) notice.value = '这题的状态已更新，已前进到下一题。'
    }
    selected.value = selected.value.filter(id => result.items.some(i => i.question_id === id && i.can_start))
    return true
  } catch (cause) { if (alive && revision === readRevision) error.value = errorMessage(cause); return false }
  finally { if (alive && revision === readRevision) loading.value = false }
}
watch(source, () => { end(); selected.value = []; today.value = null; error.value = ''; void loadToday() })
watch(page, value => { if (value === 'review' && !locked.value) void loadToday() })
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
function chooseSource(id: string) { if (locked.value || loading.value) return; source.value = id; picker.value = true }
function rate(rating: Rating) {
  if (locked.value || !current.value || !today.value) return
  // 参数在开卡上下文中冻结，后续切换/迟到响应不能改变答题角色。
  const args: ReviewInput = { p_space: props.space.id, p_role: props.role.id, p_question: current.value.question_id,
    p_rating: rating, p_seen_date: today.value.business_date, p_expected_version: current.value.version,
    p_question_version: current.value.question_version, p_request_id: crypto.randomUUID() }
  operation.value = { name: 'space_submit', args: { ...args }, kind: 'review', question: current.value.question_id }
  void execute()
}
function again(item: TodayItem, waiting: boolean) {
  if (locked.value || !today.value) return
  operation.value = { name: 'space_again', kind: 'again', question: item.question_id, args: {
    p_space: props.space.id, p_role: props.role.id, p_question: item.question_id, p_waiting: waiting,
    p_seen_date: today.value.business_date, p_expected_version: item.version, p_request_id: crypto.randomUUID(),
  } }
  void execute()
}
function undoLast() {
  if (locked.value || !today.value?.last_review) return
  const last = today.value.last_review
  operation.value = { name: 'space_undo', kind: 'undo', question: last.question_id, args: {
    p_space: props.space.id, p_role: props.role.id, p_record_id: last.record_id,
    p_expected_version: last.version, p_request_id: crypto.randomUUID(),
  } }
  void execute()
}
async function execute() {
  const op = operation.value
  if (!op || busy.value) return
  busy.value = true
  error.value = ''
  try {
    let dueDate = ''
    if (op.kind === 'review') dueDate = (await rpc(op.name, op.args)).due_date
    else if (op.kind === 'again') await rpc(op.name, op.args)
    else await rpc(op.name, op.args)
    if (!alive) return
    operation.value = null
    if (op.kind === 'review') {
      queue.value = queue.value.filter(id => id !== op.question)
      notice.value = `已保存，下次复习：${dueDate}。`
    } else notice.value = op.kind === 'undo' ? '已撤销上次评价。' : op.args.p_waiting ? '已加入稍后再练。' : '已取消稍后再练。'
    await loadToday()
  } catch (cause) {
    if (!alive) return
    error.value = errorMessage(cause)
    if (!isUncertain(cause)) { operation.value = null; await loadToday() }
  } finally { if (alive) busy.value = false }
}
function refreshOnReturn() { if (!document.hidden && !locked.value && !loading.value && page.value === 'review') void loadToday() }
const timer = window.setInterval(() => { if (today.value && today.value.business_date !== shanghaiDate()) refreshOnReturn() }, 15_000)
function beforeUnload(event: BeforeUnloadEvent) { if (locked.value) { event.preventDefault(); event.returnValue = '' } }
onMounted(() => {
  void loadToday()
  window.addEventListener('focus', refreshOnReturn)
  document.addEventListener('visibilitychange', refreshOnReturn)
  window.addEventListener('beforeunload', beforeUnload)
})
onUnmounted(() => {
  alive = false; readRevision++; clearInterval(timer); emit('busy', false)
  window.removeEventListener('focus', refreshOnReturn)
  document.removeEventListener('visibilitychange', refreshOnReturn)
  window.removeEventListener('beforeunload', beforeUnload)
})
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <span class="brand">{{ space.title }}</span>
      <nav aria-label="主导航"><button :class="{ active: page === 'review' }" :disabled="locked" @click="page = 'review'">今日复习</button><button :class="{ active: page === 'questions' }" :disabled="locked" @click="page = 'questions'">题库</button><button :class="{ active: page === 'calendar' }" :disabled="locked" @click="page = 'calendar'">学习日程</button></nav>
      <div class="role-switch" role="group" aria-label="答题角色"><button v-for="member in space.members" :key="member.id" :aria-pressed="member.id === role.id" :class="{ selected: member.id === role.id }" :disabled="locked" @click="emit('switchRole', member.id)">{{ member.nickname }}</button></div>
    </header>
    <main class="workspace">
      <KeepAlive><component :is="activeFeature" v-if="page !== 'review'" :key="page" :space-id="space.id" :role="role" :members="space.members" @changed="loadToday" @busy="featureBusy = $event" /></KeepAlive>
      <template v-if="page === 'review'">
        <div class="section-heading"><div><p class="eyebrow">{{ dateLabel }} · 上海日期</p><h1>今日复习</h1><strong>答题人：{{ role.nickname }}</strong></div><button class="text-button" :disabled="locked || loading" @click="loadToday">{{ loading ? '读取中…' : '刷新题单' }}</button></div>
        <div class="review-toolbar"><div class="segmented" aria-label="题目来源"><button :class="{ selected: source === role.id }" :disabled="locked || loading" @click="chooseSource(role.id)">我的题</button><button :class="{ selected: source === partner.id }" :disabled="locked || loading" @click="chooseSource(partner.id)">从{{ partner.nickname }}的题里选</button></div><span>待复习 {{ pending.length }} · 已完成 {{ done.length }}</span></div>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <div v-if="operation" class="notice" role="status">正在保存{{ role.nickname }}的操作。<button class="primary" :disabled="busy" @click="execute">{{ busy ? '保存中…' : '重试保存' }}</button></div>
        <div v-if="notice || today?.last_review" class="status-line" role="status"><span>{{ notice }}</span><button v-if="today?.last_review" class="text-button" :disabled="locked" @click="undoLast">撤销上次评价</button></div>
        <section v-if="picker" class="panel picker-panel">
          <div class="section-heading"><h2>选择{{ sourceName }}上传的题</h2><button class="text-button" :disabled="locked" @click="picker = false">关闭选题</button></div>
          <p v-if="!candidates.length">暂无可练题目</p>
          <div v-for="item in candidates" :key="item.question_id" class="pick-row"><input v-model="selected" type="checkbox" :value="item.question_id" :aria-label="`选择 ${item.title}`" :disabled="locked" /><button class="text-button" :disabled="locked || loading" @click="start(false, item.question_id)">{{ item.title }}</button><small class="muted">{{ reason(item) }}</small></div>
          <button class="primary" :disabled="!selected.length || locked || loading" @click="start(true, undefined, [...selected])">随机练选中的 {{ selected.length }} 题</button>
        </section>
        <div class="review-layout">
          <aside class="panel queue-panel">
            <div class="queue-header"><h2>{{ sourceName }}上传的题</h2><button class="text-button" :disabled="locked || loading" @click="picker = !picker">选题</button></div>
            <p v-if="!pending.length" class="queue-empty">暂无待复习题目</p>
            <div v-for="item in pending" :key="item.question_id" class="queue-row"><button class="queue-item" :class="{ current: current?.question_id === item.question_id }" :disabled="locked || loading" @click="start(false, item.question_id)"><span class="queue-dot" aria-hidden="true"></span><span><strong>{{ item.title }}</strong><small>{{ reason(item) }}</small></span></button><button v-if="item.reason === 'again'" class="text-button" :disabled="locked" @click="again(item, false)">取消再练</button></div>
            <details v-if="done.length" class="completed"><summary>已完成 · {{ done.length }}</summary><div v-for="item in done" :key="item.question_id" class="done-item"><details><summary>{{ item.title }}</summary><div class="markdown" v-html="renderMarkdown(item.answer_markdown)"></div></details><button class="text-button" :disabled="locked" @click="again(item, true)">稍后再练</button></div></details>
          </aside>
          <ReviewCard v-if="current && inRound" :key="`${dateLabel}:${current.question_id}:${current.version}:${current.question_version}`" :item="current" :learner-name="role.nickname" :busy="busy" :uncertain="!!operation" @rate="rate" @skip="skip" />
          <section v-else class="panel start-panel">
            <template v-if="inRound && skipped.length"><h2>{{ skipped.length }} 道题已跳过</h2><button class="primary" :disabled="locked" @click="resumeSkipped">复习跳过的题</button><button class="text-button" :disabled="locked" @click="end">结束本轮</button></template>
            <template v-else-if="pending.length"><h2>{{ pending.length }} 道题待复习</h2><button class="primary start-button" :disabled="loading || locked" @click="start()">开始复习 · {{ pending.length }} 题</button><button class="text-button" :disabled="loading || locked" @click="start(true)">随机开始</button></template>
            <template v-else><h2>{{ loading ? '正在读取题单…' : done.length ? '今日复习已完成' : '暂无待复习题目' }}</h2><button class="secondary" :disabled="loading || locked" @click="picker = true">选择题目练习</button><button class="text-button" :disabled="locked" @click="page = 'questions'">题库</button></template>
          </section>
        </div>
        <div v-if="inRound" class="review-footnote"><button class="text-button" :disabled="locked" @click="end">回到题单</button></div>
      </template>
    </main>
  </div>
</template>
