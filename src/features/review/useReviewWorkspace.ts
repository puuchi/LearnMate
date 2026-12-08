import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { makeQueue, orderedItems, reconcileQueue, shanghaiDate } from './queue'
import { orderItems, useQuestionOrder } from '../../lib/questionOrder'
import { errorMessage, rpc } from '../../lib/supabase'
import { useWriteRequest } from '../../lib/useWriteRequest'
import type { Member, Rating, ReviewInput, RpcArgs, Space, Today, TodayItem } from '../../lib/types'

export function useReviewWorkspace(props: { space: Space; role: Member; active: boolean }, emit: (event: 'busy', value: boolean) => void) {
const source = ref(''), tag = ref(''), search = ref('')
const scope = ref<'learning' | 'trial'>('learning')
const status = ref<'all' | 'pending' | 'done' | 'again'>('all')
const questionStatus = ref<'new' | 'due' | 'overdue' | 'completed' | 'other' | ''>('')
function questionState(item: TodayItem) {
  if (item.completed_today) return { key: 'completed' as const, label: '已答' }
  if (item.reason === 'new') return { key: 'new' as const, label: '新加入' }
  if (item.reason === 'due') return { key: 'due' as const, label: '到期' }
  if (item.reason === 'overdue') return { key: 'overdue' as const, label: '逾期' }
  return { key: 'other' as const, label: '待复习' }
}
function toggleTag(value: string) { if (!locked.value) tag.value = tag.value === value ? '' : value }
function toggleQuestionStatus(value: Exclude<typeof questionStatus.value, ''>) { if (!locked.value) questionStatus.value = questionStatus.value === value ? '' : value }
const tags = ref<string[]>([]), selected = ref<string[]>([])
const selecting = ref(false), filtersOpen = ref(false), showList = ref(false)
const today = ref<Today | null>(null), loading = ref(false), error = ref(''), notice = ref('')
const order = useQuestionOrder(props.space.id, props.role.id, 'review', message => { error.value = message })
const queue = ref<string[]>([]), skipped = ref<string[]>([])
const randomMode = ref(false)
const roundSelection = ref<string[] | null>(null)
const inRound = ref(false), browsedId = ref<string | null>(null)
const card = ref<{ reveal(): void; isRevealed(): boolean } | null>(null)
let alive = true, readRevision = 0, initialized = false
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let lastView: { question: string; revealed: boolean } | null = null
type Operation = { question: string } & (
  { name: 'space_submit'; args: ReviewInput; kind: 'review' }
  | { name: 'space_again'; args: RpcArgs<'space_again'>; kind: 'again' }
  | { name: 'space_undo'; args: RpcArgs<'space_undo'>; kind: 'undo' }
  | { name: 'space_mark_learned'; args: RpcArgs<'space_mark_learned'>; kind: 'join' }
)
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
      notice.value = dueDate ? '已记录，下次复习：' + dueDate : '试答已记录，未加入学习，不生成复习日期。'
    } else if (op.kind === 'join') {
      end(); scope.value = 'learning'; source.value = ''; tag.value = ''; search.value = ''; initialized = false
      notice.value = '已加入学习，今天待复习；先前试答不追溯计算。'
    } else notice.value = op.kind === 'undo' ? '已撤销上次评价。' : op.args.p_waiting ? '已留待再问。' : '已取消再问。'
    const loaded = await loadToday()
    if (op.kind === 'undo' && loaded) {
      const restored = items.value.find(item => item.question_id === op.question)
      if (restored) {
        if (restored.can_start) { browsedId.value = null; queue.value = [op.question, ...queue.value.filter(id => id !== op.question)]; inRound.value = true }
        else browsedId.value = op.question
        await nextTick()
        if (lastView?.question === op.question && lastView.revealed) card.value?.reveal()
      }
    }
  },
  async onRejected(_op, cause) { error.value = errorMessage(cause); await loadToday() },
  onUncertain(_op, cause) { error.value = errorMessage(cause) },
  onEffectError(cause) { error.value = '操作已确认，但页面更新失败：' + errorMessage(cause) },
})
const { pending: operation, busy, locked } = write
const items = computed(() => orderItems(orderedItems(today.value?.items ?? []), order.ids.value, item => item.question_id))
const dateLabel = computed(() => today.value?.business_date ?? shanghaiDate())
const progress = computed(() => ({ completed: items.value.filter(item => item.completed_today).length, total: items.value.length }))
const markedAgain = (item: TodayItem) => item.practice_again_on === dateLabel.value
const filtered = computed(() => {
  const needle = search.value.trim().toLocaleLowerCase()
  return items.value.filter(item => (!source.value || item.uploaded_by.includes(source.value))
    && (!tag.value || item.tags.includes(tag.value)) && (!questionStatus.value || questionState(item).key === questionStatus.value) && (!needle || item.title.toLocaleLowerCase().includes(needle)))
})
const pending = computed(() => filtered.value.filter(item => item.pending && !markedAgain(item)))
const waiting = computed(() => filtered.value.filter(item => markedAgain(item) && item.can_start))
const done = computed(() => filtered.value.filter(item => item.completed_today))
const visible = computed(() => orderItems(filtered.value.filter(item => status.value === 'pending' ? item.pending && !markedAgain(item)
  : status.value === 'done' ? item.completed_today : status.value === 'again' ? markedAgain(item) : true).sort((a, b) => Number(a.completed_today) - Number(b.completed_today)), order.ids.value, item => item.question_id))
const current = computed(() => items.value.find(item => item.question_id === (browsedId.value ?? queue.value[0])))
const filterCount = computed(() => Number(!!source.value) + Number(!!tag.value) + Number(!!questionStatus.value) + Number(scope.value === 'trial'))
const counts = computed(() => [
  { key: 'all' as const, label: '全部', count: filtered.value.length },
  { key: 'pending' as const, label: '待答', count: pending.value.length },
  { key: 'done' as const, label: '已答', count: done.value.length },
  { key: 'again' as const, label: '复答', count: waiting.value.length },
])
const roundPending = computed(() => roundSelection.value ? items.value.filter(item => roundSelection.value!.includes(item.question_id) && item.can_start && (item.pending || markedAgain(item))) : pending.value)
const randomAvailable = computed(() => roundPending.value.some(item => item.question_id !== current.value?.question_id))
const visibleSelectable = computed(() => visible.value.filter(item => item.can_start).map(item => item.question_id))
const allVisibleSelected = computed(() => visibleSelectable.value.length > 0 && visibleSelectable.value.every(id => selected.value.includes(id)))
function toggleVisibleSelection() {
  if (locked.value) return
  const ids = new Set(visibleSelectable.value)
  selected.value = allVisibleSelected.value ? selected.value.filter(id => !ids.has(id)) : [...new Set([...selected.value, ...ids])]
}
function toggleSelecting() { if (!locked.value) { selecting.value = !selecting.value; if (!selecting.value) selected.value = [] } }
watch(locked, value => emit('busy', value), { flush: 'sync', immediate: true })
watch(notice, value => {
  clearTimeout(noticeTimer)
  if (value) noticeTimer = setTimeout(() => { notice.value = '' }, 3000)
})
async function loadToday() {
  if (operation.value) return false
  const revision = ++readRevision, scopeValue = scope.value, previous = current.value?.question_id
  loading.value = true
  try {
    const [result, spaceTags] = await Promise.all([
      rpc('space_today', { p_space: props.space.id, p_role: props.role.id, p_source: null, p_scope: scopeValue, p_tag: null }),
      rpc('space_tags', { p_space: props.space.id }),
    ])
    if (!alive || revision !== readRevision || scope.value !== scopeValue || operation.value) return false
    tags.value = spaceTags
    const dateChanged = today.value && today.value.business_date !== result.business_date
    today.value = result
    if (dateChanged) { end(); initialized = false; status.value = 'all'; notice.value = '已跨日，题单已刷新。' }
    queue.value = reconcileQueue(queue.value, result.items)
    skipped.value = reconcileQueue(skipped.value, result.items)
    if (browsedId.value && !result.items.some(item => item.question_id === browsedId.value)) browsedId.value = null
    if (!initialized) { queue.value = makeQueue(result.items, false, undefined, undefined, Math.random, order.ids.value); inRound.value = queue.value.length > 0; initialized = true }
    else if (previous && !browsedId.value && !queue.value.includes(previous) && !busy.value) notice.value = '这题的状态已更新，已前进到下一题。'
    selected.value = selected.value.filter(id => result.items.some(item => item.question_id === id && item.can_start))
    return true
  } catch (cause) { if (alive && revision === readRevision) error.value = errorMessage(cause); return false }
  finally { if (alive && revision === readRevision) loading.value = false }
}
watch(scope, () => { end(); initialized = false; selected.value = []; today.value = null; status.value = 'all'; error.value = ''; void loadToday() })
watch(() => props.active, async active => {
  if (active && !locked.value && await loadToday() && !current.value && !skipped.value.length && pending.value.length) setQueue()
})
function setQueue(random = false, first?: string, chosen?: string[]) {
  roundSelection.value = chosen ? [...chosen] : null
  queue.value = makeQueue(chosen ? items.value : filtered.value, random, first, chosen, Math.random, order.ids.value)
  skipped.value = []; browsedId.value = null; inRound.value = queue.value.length > 0
  selecting.value = false; showList.value = false
}
async function start(random = false, first?: string, chosen?: string[]) {
  if (locked.value || loading.value) return
  error.value = ''
  if (await loadToday()) setQueue(random, first, chosen)
}
async function openItem(item: TodayItem) {
  if (locked.value || loading.value) return
  if (item.can_start) await start(false, item.question_id)
  else { browsedId.value = item.question_id; showList.value = false }
}
async function randomQuestion() {
  if (locked.value || loading.value || !await loadToday()) return
  const choices = pending.value.filter(item => item.question_id !== current.value?.question_id)
  const first = choices[Math.floor(Math.random() * choices.length)]
  if (first) setQueue(true, first.question_id)
}
function toggleMode() {
  if (locked.value) return
  randomMode.value = !randomMode.value
  const first = current.value?.question_id
  if (!browsedId.value && first) queue.value = makeQueue(roundSelection.value ? items.value : filtered.value, randomMode.value, first, roundSelection.value ?? undefined, Math.random, order.ids.value)
}
async function nextQuestion() {
  if (locked.value || loading.value || !await loadToday()) return
  const choices = roundPending.value
  if (choices.length < 2) return
  const currentId = current.value?.question_id
  const i = choices.findIndex(item => item.question_id === currentId)
  const candidates = choices.filter(item => item.question_id !== currentId)
  const target = randomMode.value ? candidates[Math.floor(Math.random() * candidates.length)] : choices[(i + 1) % choices.length]
  if (target) { browsedId.value = null; queue.value = [target.question_id, ...queue.value.filter(id => id !== target.question_id)]; inRound.value = true }
}
function skip() { if (locked.value) return; const id = queue.value.shift(); if (id) skipped.value.push(id) }
function resumeSkipped() { if (locked.value) return; browsedId.value = null; queue.value = reconcileQueue(skipped.value, items.value); skipped.value = []; inRound.value = queue.value.length > 0 }
function end() { roundSelection.value = null; queue.value = []; skipped.value = []; browsedId.value = null; inRound.value = false }
function rate(rating: Rating, waiting = false) {
  if (locked.value || !current.value || !today.value || browsedId.value) return
  lastView = { question: current.value.question_id, revealed: card.value?.isRevealed() ?? false }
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
function undoRecord(question: string, recordId: string, version: number) {
  if (locked.value) return
  void write.start({ name: 'space_undo', kind: 'undo', question, args: {
    p_space: props.space.id, p_role: props.role.id, p_record_id: recordId,
    p_expected_version: version, p_request_id: crypto.randomUUID(),
  } })
}
function undoCurrent() {
  const item = current.value
  if (!item?.completed_today || !item.latest_record_id) return
  undoRecord(item.question_id, item.latest_record_id, item.version)
}
function undoLast() {
  const last = today.value?.last_review
  if (last) undoRecord(last.question_id, last.record_id, last.version)
}
function joinItem(item: TodayItem | undefined) {
  if (locked.value || !item?.is_trial) return
  void write.start({ name: 'space_mark_learned', kind: 'join', question: item.question_id, args: {
    p_space: props.space.id, p_role: props.role.id, p_question_ids: [item.question_id], p_request_id: crypto.randomUUID(),
  } })
}
async function reorderReview(sourceId: string, targetId: string, after: boolean) {
  const sourceItem = visible.value.find(item => item.question_id === sourceId), targetItem = visible.value.find(item => item.question_id === targetId)
  if (!sourceItem || !targetItem) return
  const currentId = queue.value[0]
  await order.move(items.value.map(item => item.question_id), visible.value.map(item => item.question_id), sourceId, targetId, after)
  if (!randomMode.value && currentId) {
    const remaining = new Set(queue.value.slice(1))
    queue.value = [currentId, ...items.value.map(item => item.question_id).filter(id => remaining.has(id))]
  }
}
function clearFilters() { search.value = ''; source.value = ''; tag.value = ''; questionStatus.value = ''; status.value = 'all' }
function refreshOnReturn() { if (!document.hidden && !locked.value && !loading.value && props.active) void loadToday() }
const timer = window.setInterval(() => { if (today.value && today.value.business_date !== shanghaiDate()) refreshOnReturn() }, 15_000)
onMounted(() => { void order.load().then(() => loadToday()); window.addEventListener('focus', refreshOnReturn); document.addEventListener('visibilitychange', refreshOnReturn) })
onUnmounted(() => {
  alive = false; readRevision++; clearInterval(timer); clearTimeout(noticeTimer); emit('busy', false)
  window.removeEventListener('focus', refreshOnReturn); document.removeEventListener('visibilitychange', refreshOnReturn)
})

return { order, items, queue, reorderReview, source, tag, search, scope, status, questionStatus, questionState, toggleTag, toggleQuestionStatus, tags, selected, selecting, filtersOpen, showList, visibleSelectable, allVisibleSelected, toggleVisibleSelection, toggleSelecting,
 today, loading, error, notice, skipped, inRound, browsedId, card, write, operation, busy, locked,
 dateLabel, progress, markedAgain, filtered, pending, waiting, done, visible, current, filterCount, counts,
 randomAvailable, randomMode, toggleMode, nextQuestion, loadToday, start, openItem, randomQuestion, skip, resumeSkipped, end, rate, again,
 undoCurrent, undoLast, joinItem, clearFilters }
}
