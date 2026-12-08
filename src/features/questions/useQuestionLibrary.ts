import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Member, Question, RpcArgs, Space } from '../../lib/types'
import { errorMessage, rpc } from '../../lib/supabase'
import { orderItems, useQuestionOrder } from '../../lib/questionOrder'
import { useWriteRequest } from '../../lib/useWriteRequest'
import { useImportDraft } from './useImportDraft'
import { normalizeTitle, parseTagText } from './parser'

type Command =
  | { kind: 'save'; payload: RpcArgs<'space_save_question'> }
  | { kind: 'join'; payload: RpcArgs<'space_mark_learned'> }
  | { kind: 'import'; payload: RpcArgs<'space_confirm_import'> }

export function useQuestionLibrary(props: { space: Space; role: Member; active: boolean }, emit: (event: 'busy', value: boolean) => void) {
  const questions = ref<Question[]>([]), search = ref(''), selectedId = ref('')
  const filter = ref<'all' | 'learning' | 'unjoined'>('learning'), tagFilter = ref(''), checkedIds = ref<string[]>([])
  const tags = computed(() => [...new Set(questions.value.flatMap(item => item.tags))].sort((a, b) => a.localeCompare(b, 'zh')))
  const isLearned = (q: Question) => q.learning_states.some(state => state.role_id === props.role.id)
  const mode = ref<'view' | 'edit' | 'import'>('view')
  const trialOpen = ref(false)
  const loading = ref(false), error = ref(''), notice = ref(''), answerShown = ref(false)
  const order = useQuestionOrder(props.space.id, props.role.id, 'library', message => { error.value = message })
  const ordered = computed(() => orderItems(questions.value, order.ids.value, item => item.id))
  const editor = ref({ id: '', title: '', answer: '', tags: '', version: null as number | null, source: null as string | null })
  let revision = 0, alive = true
  const selected = computed(() => questions.value.find(q => q.id === selectedId.value))
  const learned = computed(() => !!selected.value && isLearned(selected.value))
  const visible = computed(() => { const q = search.value.trim().toLocaleLowerCase(); return ordered.value.filter(item => (filter.value === 'all' || (filter.value === 'learning' ? isLearned(item) : !isLearned(item))) && (!tagFilter.value || item.tags.includes(tagFilter.value)) && (!q || item.title.toLocaleLowerCase().includes(q) || item.tags.some(tag => tag.toLocaleLowerCase().includes(q)))) })
  const draft = useImportDraft(() => questions.value, (kind, message) => { if (kind === 'error') error.value = message; else notice.value = message })
  async function load() {
    const token = ++revision; loading.value = true
    try {
      const data = await rpc('space_library', { p_space: props.space.id, p_source: null })
      if (!alive || token !== revision) return
      questions.value = data
      if (selectedId.value && !data.some(q => q.id === selectedId.value)) selectedId.value = ''
      checkedIds.value = checkedIds.value.filter(id => data.some(q => q.id === id && !isLearned(q)))
    } catch (cause) { if (alive && token === revision) error.value = errorMessage(cause) }
    finally { if (alive && token === revision) loading.value = false }
  }
  const write = useWriteRequest<Command, void>({
    async execute(command) {
      if (command.kind === 'save') await rpc('space_save_question', command.payload)
      else if (command.kind === 'join') await rpc('space_mark_learned', command.payload)
      else await rpc('space_confirm_import', command.payload)
    },
    onAttempt() { error.value = '' },
    async onSuccess(command) {
      if (command.kind === 'save') { selectedId.value = command.payload.p_id; mode.value = 'view'; notice.value = '已保存' }
      if (command.kind === 'join') { checkedIds.value = []; notice.value = '已加入学习，今天可以复习' }
      if (command.kind === 'import') { draft.confirmed(); mode.value = 'view'; notice.value = '已导入并加入学习' }
      await load()
    },
    async onRejected(_command, cause) { error.value = errorMessage(cause); await load() },
    onUncertain(_command, cause) { error.value = errorMessage(cause) },
    onEffectError(cause) { error.value = '已保存，但刷新失败：' + errorMessage(cause) },
  })
  watch(write.locked, value => { draft.setFrozen(value); emit('busy', value) }, { immediate: true, flush: 'sync' })
  function open(question?: Question) {
    if (write.locked.value) return
    editor.value = { id: question?.id || crypto.randomUUID(), title: question?.title || '', answer: question?.answer_markdown || '', tags: question?.tags.join(' ') || '', version: question?.version ?? null, source: question?.source ?? null }
    mode.value = 'edit'; error.value = ''; notice.value = ''
  }
  function save() {
    if (!editor.value.title.trim() || write.locked.value) { if (!editor.value.title.trim()) error.value = '请填写题目'; return }
    const q = editor.value
    const duplicate = questions.value.find(item => item.id !== q.id && normalizeTitle(item.title) === normalizeTitle(q.title))
    if (duplicate) { error.value = '题库已有同名题，请先查看已有题目'; return }
    void write.start({ kind: 'save', payload: { p_space: props.space.id, p_uploader: props.role.id, p_id: q.id, p_title: q.title.trim(), p_answer: q.answer, p_tags: parseTagText(q.tags), p_source: q.source, p_expected_version: q.version, p_request_id: crypto.randomUUID() } })
  }
  const visibleJoinable = computed(() => visible.value.filter(q => !isLearned(q)).map(q => q.id))
  const allChecked = computed(() => visibleJoinable.value.length > 0 && visibleJoinable.value.every(id => checkedIds.value.includes(id)))
  function toggleAll() {
    const ids = new Set(visibleJoinable.value)
    checkedIds.value = allChecked.value ? checkedIds.value.filter(id => !ids.has(id)) : [...new Set([...checkedIds.value, ...ids])]
  }
  function joinChecked() {
    if (!checkedIds.value.length || write.locked.value) return
    void write.start({ kind: 'join', payload: { p_space: props.space.id, p_role: props.role.id, p_question_ids: [...checkedIds.value], p_request_id: crypto.randomUUID() } })
  }
  function join() {
    if (!selected.value || learned.value || write.locked.value) return
    void write.start({ kind: 'join', payload: { p_space: props.space.id, p_role: props.role.id, p_question_ids: [selected.value.id], p_request_id: crypto.randomUUID() } })
  }
  function choose(id: string) { if (write.locked.value || mode.value !== 'view') return; selectedId.value = selectedId.value === id ? '' : id; answerShown.value = false; trialOpen.value = false; notice.value = ''; error.value = '' }
  function onPaste(event: ClipboardEvent) {
    if (!event.clipboardData) return
    const html = event.clipboardData.getData('text/html'), text = event.clipboardData.getData('text/plain')
    if (html || text) { event.preventDefault(); error.value = ''; draft.accept({ html, text }) }
  }
  function confirmImport() {
    if (write.locked.value) return
    draft.recheck()
    const payload = draft.toPayload(props.space.id, props.role.id, props.space.members.map(member => member.id))
    if (payload) void write.start({ kind: 'import', payload })
  }
  function close() { if (!write.locked.value) { mode.value = 'view'; error.value = '' } }
  watch(() => props.active, active => { if (active && mode.value === 'view' && !write.locked.value) void load() })
  onMounted(() => { void load(); void order.load() })
  onUnmounted(() => { alive = false; revision++; emit('busy', false) })
  return { order, ordered, questions, search, filter, tagFilter, tags, checkedIds, isLearned, visibleJoinable, allChecked, toggleAll, joinChecked, selected, selectedId, learned, trialOpen, visible, mode, loading, error, notice, answerShown, editor, draft, write, open, save, join, choose, onPaste, confirmImport, close, load }
}
