<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { errorMessage, rpc } from '../../lib/supabase'
import { useWriteRequest } from '../../lib/useWriteRequest'
import type { ImportItem, Member, Question, RpcArgs, RpcResult } from '../../lib/types'
import { renderMarkdown } from '../../lib/markdown'
import { mergeParsed, normalizeTitle, parsePaste, splitParsed, type ParsedQuestion } from './parser'

const props = defineProps<{ spaceId: string; role: Member; members: Member[] }>()
const emit = defineEmits<{ changed: []; busy: [value: boolean] }>()

type LibraryWrite =
  | { kind: 'save'; payload: RpcArgs<'space_save_question'>; label: string }
  | { kind: 'mark'; spaceId: string; roles: string[]; questionIds: string[]; requestIds: string[] }
  | { kind: 'import'; payload: RpcArgs<'space_confirm_import'> }
type LibraryResult =
  | { kind: 'save'; saved: Question; label: string }
  | { kind: 'mark'; questionIds: string[] }
  | { kind: 'import'; result: RpcResult<'space_confirm_import'> }
const write = useWriteRequest<LibraryWrite, LibraryResult>({
  async execute(command) {
    if (command.kind === 'save') return { kind: 'save', saved: await rpc('space_save_question', command.payload), label: command.label }
    if (command.kind === 'import') return { kind: 'import', result: await rpc('space_confirm_import', command.payload) }
    for (let index = 0; index < command.roles.length; index++) {
      await rpc('space_mark_learned', { p_space: command.spaceId, p_role: command.roles[index],
        p_question_ids: command.questionIds, p_request_id: command.requestIds[index] })
    }
    return { kind: 'mark', questionIds: command.questionIds }
  },
  onAttempt() { error.value = '' },
  async onSuccess(_command, result) {
    if (result.kind === 'save') {
      if (editor.value?.id === result.saved.id) editor.value = null
      notice.value = `已保存「${result.label}」。保存不会创建学习进度，需要时再标记今天学了。`
    } else if (result.kind === 'mark') {
      selected.value = []
      notice.value = `已标记 ${result.questionIds.length} 题。重复标记不会重置原有阶段。`
    } else {
      preview.value = []; previewWarnings.value = []; originalPaste.value = ''
      pasteHtml.value = ''; pasteText.value = ''; importOpen.value = false
      notice.value = `已导入 ${result.result.count} 题，首学 ${result.result.learned_count} 题。`
    }
    await load()
    emit('changed')
  },
  async onRejected(_command, cause) { error.value = errorMessage(cause); await load() },
  onUncertain(command) {
    error.value = command.kind === 'import' ? '网络未能确认导入结果。已保留原请求与预览，可直接重试。'
      : command.kind === 'save' ? '网络未能确认保存结果。已保留原请求，可直接重试。'
      : '网络未能确认标记结果。已保留原请求，可直接重试。'
  },
  onEffectError(cause) { error.value = `操作已确认，但页面更新失败：${errorMessage(cause)}` },
})
const { busy, locked } = write
const pendingSave = computed(() => write.pending.value?.kind === 'save' ? write.pending.value : null)
const uncertainMark = computed(() => write.pending.value?.kind === 'mark' ? write.pending.value : null)
const pendingImport = computed(() => write.pending.value?.kind === 'import' ? write.pending.value.payload : null)
const importing = computed(() => busy.value && !!pendingImport.value)

let alive = true
let contextToken = 0
onUnmounted(() => { alive = false; contextToken++ })

const library = ref<Question[]>([])
const loading = ref(false)
const error = ref('')
const notice = ref('')
const search = ref('')
const sourceFilter = ref<string>('')
const selected = ref<string[]>([])
const markScope = ref<'self' | 'both'>('self')

const partner = computed(() => props.members.find(member => member.id !== props.role.id) ?? null)

function memberName(id: string): string {
  return props.members.find(member => member.id === id)?.nickname ?? '未知角色'
}

function uploaderText(question: Question): string {
  const ids = Array.isArray(question.uploaded_by) ? question.uploaded_by : []
  return ids.length ? ids.map(memberName).join('、') : '未记录上传人'
}

const visible = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  return library.value.filter(question => {
    if (sourceFilter.value && !(question.uploaded_by ?? []).includes(sourceFilter.value)) return false
    if (!keyword) return true
    return question.title.toLowerCase().includes(keyword)
  })
})

const selectedWithAnswer = computed(() => selected.value.filter(id => {
  const question = library.value.find(item => item.id === id)
  return !!question && question.answer_markdown.trim().length > 0
}))

const selectedWithoutAnswer = computed(() => selected.value.length - selectedWithAnswer.value.length)

let readSeq = 0
async function load() {
  const token = contextToken
  const seq = ++readSeq
  loading.value = true
  try {
    const data = await rpc('space_library', { p_space: props.spaceId, p_source: null })
    // 较早的读取即使晚到也不能覆盖较新的题库。
    if (!alive || token !== contextToken || seq !== readSeq) return
    library.value = Array.isArray(data) ? data : []
  } catch (cause) {
    if (!alive || token !== contextToken || seq !== readSeq) return
    error.value = errorMessage(cause)
  } finally {
    if (alive && token === contextToken && seq === readSeq) loading.value = false
  }
}

onMounted(() => { void load() })

watch(() => [props.spaceId, props.role.id] as const, () => {
  contextToken++
  selected.value = []
  write.reset()
  error.value = ''
  notice.value = ''
  editor.value = null
  preview.value = []
  originalPaste.value = ''
  if (props.spaceId) void load()
})

function toggleAll(value: boolean) {
  selected.value = value ? visible.value.filter(question => question.answer_markdown.trim()).map(question => question.id) : []
}

/* ---------- 新增 / 编辑 ---------- */

interface EditorState {
  id: string
  isNew: boolean
  title: string
  answer: string
  source: string
  version: number | null
  requestId: string
  signature: string
}

const editor = ref<EditorState | null>(null)

function signatureOf(state: { title: string; answer: string; source: string }): string {
  return JSON.stringify([state.title, state.answer, state.source])
}

function openEditor(question?: Question) {
  const source = question?.source ?? ''
  const state: EditorState = {
    id: question?.id ?? crypto.randomUUID(),
    isNew: !question,
    title: question?.title ?? '',
    answer: question?.answer_markdown ?? '',
    source,
    version: question?.version ?? null,
    requestId: crypto.randomUUID(),
    signature: '',
  }
  state.signature = signatureOf(state)
  editor.value = state
  error.value = ''
  notice.value = ''
}

async function sendSave(payload: RpcArgs<'space_save_question'>, label: string) {
  await write.start({ kind: 'save', payload, label })
}

async function saveEditor() {
  if (!editor.value || busy.value) return
  const state = editor.value
  if (!state.title.trim()) {
    error.value = '题目不能为空。'
    return
  }
  const signature = signatureOf(state)
  if (signature !== state.signature) {
    state.signature = signature
    state.requestId = crypto.randomUUID()
  }
  const payload: RpcArgs<'space_save_question'> = {
    p_space: props.spaceId,
    p_uploader: props.role.id,
    p_id: state.id,
    p_title: state.title.trim(),
    p_answer: state.answer,
    p_source: state.source.trim() || null,
    p_expected_version: state.version,
    p_request_id: state.requestId,
  }
  await sendSave(payload, state.title.trim())
}

async function retrySave() { if (pendingSave.value) await write.retry() }

/* ---------- 标记学过 ---------- */

async function sendMark(roles: string[], questionIds: string[], requestIds: string[]) {
  await write.start({ kind: 'mark', spaceId: props.spaceId, roles, questionIds, requestIds })
}

async function markLearned() {
  if (busy.value) return
  const ids = selectedWithAnswer.value.slice()
  if (!ids.length) {
    error.value = '选中的题都没有答案，不能标记已学。'
    return
  }
  const roles = markScope.value === 'both' ? props.members.map(member => member.id) : [props.role.id]
  await sendMark(roles, ids, roles.map(() => crypto.randomUUID()))
}

async function retryMark() { if (uncertainMark.value) await write.retry() }

/* ---------- 粘贴导入 ---------- */

interface PreviewItem {
  key: string
  newId: string
  title: string
  answer: string
  source: string
  warnings: string[]
  include: boolean
  choice: 'create' | 'reuse' | 'update'
  existing: { id: string; title: string; version: number } | null
  allowDuplicate: boolean
  batchDuplicate: boolean
  mergeSelected: boolean
  splitAt: number
}

const importOpen = ref(false)
const pasteHtml = ref('')
const pasteText = ref('')
const originalPaste = ref('')
const preview = ref<PreviewItem[]>([])
const batchId = ref('')
const previewWarnings = ref<string[]>([])
const learners = ref<'store' | 'self' | 'both'>('self')

function existingFor(title: string) {
  const key = normalizeTitle(title)
  if (!key) return null
  const found = library.value.find(question => normalizeTitle(question.title) === key)
  return found ? { id: found.id, title: found.title, version: found.version } : null
}

function buildPreview() {
  const result = parsePaste({ html: pasteHtml.value, text: pasteText.value })
  previewWarnings.value = result.warnings.slice()
  batchId.value = crypto.randomUUID()
  const seen = new Set<string>()
  preview.value = result.items.map((item: ParsedQuestion, index: number) => {
    const key = normalizeTitle(item.title)
    const existing = existingFor(item.title)
    const batchDuplicate = !!key && seen.has(key)
    if (key) seen.add(key)
    const warnings = item.warnings.slice()
    if (existing) warnings.push(`题库里已有同名题「${existing.title}」（版本 ${existing.version}）：请选择复用、更新答案或保存为异题。`)
    if (batchDuplicate) warnings.push('本次粘贴中前面有同名题：请选择合并，或确认保存为异题。')
    return {
      key: `${index}-${crypto.randomUUID()}`,
      newId: crypto.randomUUID(),
      title: item.title,
      answer: item.answer,
      source: item.source || '语雀',
      warnings,
      include: true,
      choice: existing ? 'reuse' : 'create',
      existing,
      allowDuplicate: false,
      batchDuplicate,
      mergeSelected: false,
      splitAt: item.answer.length,
    }
  })
}

async function readClipboard() {
  try {
    if (!navigator.clipboard?.read) return null
    const items = await navigator.clipboard.read()
    let html = ''
    let text = ''
    for (const item of items) {
      if (!html && item.types.includes('text/html')) html = await (await item.getType('text/html')).text()
      if (!text && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text()
    }
    return html || text ? { html, text } : null
  } catch {
    return null
  }
}

async function pasteFromClipboard() {
  error.value = ''
  const clip = await readClipboard()
  if (!clip) {
    error.value = '无法直接读取剪贴板，请在下面输入框里按 Ctrl+V 粘贴。'
    return
  }
  pasteHtml.value = clip.html
  pasteText.value = clip.text
  originalPaste.value = clip.text || clip.html
  buildPreview()
}

function onPaste(event: ClipboardEvent) {
  const data = event.clipboardData
  if (!data) return
  const html = data.getData('text/html')
  const text = data.getData('text/plain')
  if (!html && !text) return
  event.preventDefault()
  pasteHtml.value = html
  pasteText.value = text
  originalPaste.value = text || html
  buildPreview()
}

function parseTyped() {
  originalPaste.value = pasteText.value || pasteHtml.value
  buildPreview()
}

function mergeSelected() {
  const indexes = preview.value.map((item, index) => (item.mergeSelected ? index : -1)).filter(index => index >= 0)
  if (indexes.length < 2) {
    error.value = '请勾选两道以上相邻的题再合并。'
    return
  }
  const contiguous = indexes.every((index, position) => position === 0 || index === indexes[position - 1] + 1)
  if (!contiguous) {
    error.value = '只能合并相邻的题。'
    return
  }
  const first = preview.value[indexes[0]]
  const rest = indexes.slice(1).map(index => preview.value[index])
  const merged = mergeParsed(
    { title: first.title, answer: first.answer, source: first.source, warnings: first.warnings },
    rest.map(item => ({ title: item.title, answer: item.answer, source: item.source, warnings: item.warnings })),
  )
  first.title = merged.title
  first.answer = merged.answer
  first.warnings = merged.warnings
  first.mergeSelected = false
  preview.value = preview.value.filter((_, index) => !indexes.slice(1).includes(index))
  notice.value = '已合并相邻题，确认前仍可继续修改。'
}

function splitItem(index: number) {
  const item = preview.value[index]
  const parts = splitParsed(
    { title: item.title, answer: item.answer, source: item.source, warnings: item.warnings },
    item.splitAt,
  )
  if (!parts) {
    error.value = '请在答案中选好分割位置，前后都要有内容。'
    return
  }
  const next = preview.value.slice()
  next.splice(index, 1, { ...item, answer: parts[0].answer, warnings: parts[0].warnings })
  next.splice(index + 1, 0, {
    ...item,
    key: `${index}-${crypto.randomUUID()}`,
    newId: crypto.randomUUID(),
    title: parts[1].title,
    answer: parts[1].answer,
    warnings: parts[1].warnings,
    existing: existingFor(parts[1].title),
    choice: existingFor(parts[1].title) ? 'reuse' : 'create',
  })
  preview.value = next
  notice.value = '已拆分为两道题，确认前仍可继续修改。'
}

function importItems(): ImportItem[] {
  return preview.value.filter(item => item.include).map(item => {
    const base: ImportItem = {
      id: item.choice === 'create' ? item.newId : item.existing?.id ?? item.newId,
      title: item.title.trim(),
      answer_markdown: item.answer,
      source: item.source.trim() || null,
      action: item.choice,
      expected_version: item.choice === 'create' ? null : item.existing?.version ?? null,
    }
    if (item.choice === 'create' && item.allowDuplicate) base.allow_duplicate = true
    return base
  })
}

async function sendImport(payload: RpcArgs<'space_confirm_import'>) {
  await write.start({ kind: 'import', payload })
}

async function confirmImport() {
  if (busy.value) return
  const items = importItems()
  if (!items.length) {
    error.value = '没有勾选要导入的题目。'
    return
  }
  const unresolved = preview.value.filter(item => item.include
    && item.choice === 'create' && (item.existing || item.batchDuplicate) && !item.allowDuplicate)
  if (unresolved.length) {
    error.value = '有同名题还没决定：请选择复用、更新答案，或明确勾选保存为异题。'
    return
  }
  const payload: RpcArgs<'space_confirm_import'> = {
    p_space: props.spaceId,
    p_uploader: props.role.id,
    p_batch_id: batchId.value || crypto.randomUUID(),
    p_items: items,
    p_learners: learners.value === 'both'
      ? props.members.map(member => member.id)
      : learners.value === 'self' ? [props.role.id] : [],
  }
  await sendImport(payload)
}

async function retryImport() { if (pendingImport.value) await write.retry() }

function closeImport() {
  if (locked.value) return
  importOpen.value = false
  preview.value = []
  previewWarnings.value = []
}
// 合成锁：只要有未确认的写入结果就同步锁住父页面的角色切换，避免丢掉原请求。
watch(locked, value => emit('busy', value), { flush: 'sync' })
</script>

<template>
  <section class="library">
    <div class="section-heading">
      <div>
        <h1>题库</h1>
        <p class="muted role-line">上传角色：<strong>{{ role.nickname }}</strong>。新题和导入的题都记在这个角色名下；标记学过默认也只标这个角色。</p>
      </div>
      <button class="primary" type="button" :disabled="locked" @click="openEditor()">新增题目</button>
    </div>

    <p v-if="error" class="error" role="alert">
      {{ error }}
      <button v-if="pendingSave" type="button" class="text-button" :disabled="busy" @click="retrySave">用原请求重试保存</button>
      <button v-if="uncertainMark" type="button" class="text-button" :disabled="busy" @click="retryMark">用原请求重试标记</button>
      <button v-if="pendingImport" type="button" class="text-button" :disabled="busy" @click="retryImport">用原请求重试导入</button>
    </p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <form v-if="editor" class="panel editor" @submit.prevent="saveEditor">
      <div class="section-heading">
        <h2>{{ editor.isNew ? '新增题目' : '编辑题目' }}</h2>
        <span class="muted">上传角色：{{ role.nickname }}<template v-if="editor.version"> · 版本 {{ editor.version }}</template></span>
      </div>
      <label>题目<input v-model="editor.title" required maxlength="300" :disabled="locked" /></label>
      <label>答案（Markdown，可暂时留空）<textarea v-model="editor.answer" rows="9" :disabled="locked"></textarea></label>
      <label>来源<input v-model="editor.source" :disabled="locked" placeholder="例如 语雀" /></label>
      <details v-if="editor.answer.trim()">
        <summary>预览答案</summary>
        <div class="markdown" v-html="renderMarkdown(editor.answer)"></div>
      </details>
      <div class="actions">
        <button class="primary" type="submit" :disabled="locked">{{ busy ? '保存中…' : '保存到题库' }}</button>
        <button type="button" class="secondary" :disabled="locked" @click="editor = null">关闭</button>
        <button v-if="pendingSave" type="button" class="secondary" :disabled="busy" @click="retrySave">用原请求重试</button>
      </div>
    </form>

    <div class="library-tools">
      <label class="search-label">
        <span class="sr-only">搜索题名</span>
        <input v-model="search" type="search" placeholder="搜索题名" />
      </label>
      <label class="source-label">
        <span class="sr-only">按来源筛选</span>
        <select v-model="sourceFilter" :disabled="locked">
          <option value="">全部来源</option>
          <option :value="role.id">{{ role.nickname }}上传的</option>
          <option v-if="partner" :value="partner.id">{{ partner.nickname }}上传的</option>
        </select>
      </label>
      <span class="muted">共 {{ visible.length }} 题</span>
      <button type="button" class="text-button" :disabled="locked" @click="importOpen = !importOpen">{{ importOpen ? '收起粘贴导入' : '粘贴语雀题目' }}</button>
    </div>

    <div v-if="selected.length" class="selection-bar">
      <span>选中 {{ selectedWithAnswer.length }} 题可标记<template v-if="selectedWithoutAnswer">（{{ selectedWithoutAnswer }} 题缺答案，已跳过）</template></span>
      <select v-model="markScope" aria-label="标记谁学过" :disabled="locked">
        <option value="self">{{ role.nickname }}今天学了</option>
        <option value="both">两人都学了</option>
      </select>
      <button class="primary" type="button" :disabled="locked || !selectedWithAnswer.length" @click="markLearned">标记今天学了</button>
      <button type="button" class="text-button" :disabled="locked" @click="selected = []">取消选择</button>
    </div>

    <div class="panel question-list">
      <div v-if="loading && !library.length" class="empty-state">正在读取题库…</div>
      <div v-else-if="!visible.length" class="empty-state">
        <h2>{{ search || sourceFilter ? '没有匹配的题目' : '题库还是空的' }}</h2>
      </div>
      <template v-else>
        <div class="list-top">
          <button type="button" class="text-button" :disabled="locked" @click="toggleAll(selected.length === 0)">全选有答案的题</button>
        </div>
        <div v-for="question in visible" :key="question.id" class="library-row">
          <input
            v-model="selected"
            type="checkbox"
            :value="question.id"
            :aria-label="`选择 ${question.title}`"
            :disabled="locked || !question.answer_markdown.trim()"
          />
          <div>
            <strong>{{ question.title }}</strong>
            <span class="muted">{{ uploaderText(question) }} 上传 · 版本 {{ question.version }}<template v-if="question.source"> · 来源 {{ question.source }}</template><template v-if="!question.answer_markdown.trim()"> · 缺答案，暂不能标记</template></span>
          </div>
          <button type="button" class="text-button" :disabled="locked" @click="openEditor(question)">编辑</button>
        </div>
      </template>
    </div>

    <section v-if="importOpen" class="panel import">
      <div class="section-heading">
        <h2>粘贴语雀题目</h2>
        <span class="muted">上传角色：{{ role.nickname }}</span>
      </div>
      <div class="actions">
        <button type="button" class="secondary" :disabled="locked" @click="pasteFromClipboard">读剪贴板</button>
        <button type="button" class="text-button" :disabled="locked" @click="closeImport">关闭导入</button>
      </div>
      <label>粘贴内容（可直接按 Ctrl+V）
        <textarea
          v-model="pasteText"
          rows="6"
          :disabled="locked"
          placeholder="在这里粘贴语雀里复制的内容，会优先使用剪贴板里的 HTML 结构"
          @paste="onPaste"
        ></textarea>
      </label>
      <div class="actions">
        <button type="button" class="secondary" :disabled="locked || !pasteText.trim()" @click="parseTyped">解析预览</button>
        <span v-if="originalPaste" class="muted">原始粘贴保留到确认成功，共 {{ originalPaste.length }} 字。</span>
      </div>

      <p v-for="warning in previewWarnings" :key="warning" class="warn">{{ warning }}</p>

      <template v-if="preview.length">
        <div class="preview-head">
          <span class="muted">预览 {{ preview.length }} 题，勾选 {{ preview.filter(item => item.include).length }} 题</span>
          <button type="button" class="text-button" :disabled="locked" @click="mergeSelected">合并勾选为相邻题</button>
        </div>
        <article v-for="(item, index) in preview" :key="item.key" class="preview-item">
          <div class="preview-row">
            <input v-model="item.include" type="checkbox" :aria-label="`导入第 ${index + 1} 题`" :disabled="locked" />
            <input v-model="item.mergeSelected" type="checkbox" :aria-label="`把第 ${index + 1} 题参与合并`" :disabled="locked" />
            <strong>第 {{ index + 1 }} 题</strong>
            <span class="muted">{{ item.answer.trim() ? '有答案' : '缺答案，只能入库' }}</span>
          </div>
          <label>题名<input v-model="item.title" :disabled="locked" /></label>
          <label>来源<input v-model="item.source" :disabled="locked" /></label>
          <label>答案（Markdown）
            <textarea
              v-model="item.answer"
              rows="5"
              :disabled="locked"
              @click="item.splitAt = ($event.target as HTMLTextAreaElement).selectionStart ?? item.answer.length"
              @keyup="item.splitAt = ($event.target as HTMLTextAreaElement).selectionStart ?? item.answer.length"
            ></textarea>
          </label>
          <div class="actions">
            <button type="button" class="text-button" :disabled="locked" @click="splitItem(index)">在光标处拆分为新题</button>
            <details v-if="item.answer.trim()">
              <summary>预览答案</summary>
              <div class="markdown" v-html="renderMarkdown(item.answer)"></div>
            </details>
          </div>
          <p v-for="warning in item.warnings" :key="warning" class="warn">{{ warning }}</p>
          <div v-if="item.existing || item.batchDuplicate" class="duplicate">
            <span class="muted"><template v-if="item.existing">题库同名题「{{ item.existing.title }}」版本 {{ item.existing.version }}</template><template v-else>本次粘贴前面已有同名题</template>：</span>
            <label class="radio"><input v-model="item.choice" type="radio" value="reuse" :disabled="locked || !item.existing" />复用已有题</label>
            <label class="radio"><input v-model="item.choice" type="radio" value="update" :disabled="locked || !item.existing" />更新答案（版本 {{ item.existing?.version ?? '-' }}）</label>
            <label class="radio"><input v-model="item.choice" type="radio" value="create" :disabled="locked" />保存为异题</label>
            <label v-if="item.choice === 'create'" class="radio"><input v-model="item.allowDuplicate" type="checkbox" :disabled="locked" />确认保留为同名异题</label>
          </div>
        </article>

        <div class="confirm-bar">
          <label>首学
            <select v-model="learners" :disabled="locked">
              <option value="self">{{ role.nickname }}今天学了（仅对有答案的题）</option>
              <option value="store">仅入库，不标记</option>
              <option value="both">两人都学了</option>
            </select>
          </label>
          <button class="primary" type="button" :disabled="locked" @click="confirmImport">{{ importing ? '导入中…' : '确认导入' }}</button>
          <button v-if="pendingImport" type="button" class="secondary" :disabled="busy" @click="retryImport">用原请求重试导入</button>
          <span class="muted">确认后按固定批次和题目 ID 提交，重试不会重复造题。</span>
        </div>
      </template>
    </section>
  </section>
</template>

<style scoped>
.library{display:flex;flex-direction:column;gap:16px}
.role-line{margin:6px 0 0;font-size:13px}
.role-line strong{color:var(--green,#28594b)}
.library-tools{display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:13px}
.search-label{flex:1;min-width:160px;max-width:360px}
.source-label{width:auto}
.source-label select{width:auto;min-height:40px}
.selection-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;background:#e8eee1;border-radius:10px;font-size:13px}
.selection-bar select{width:auto;max-width:240px;min-height:40px}
.question-list{padding:0}
.list-top{padding:10px 20px;border-bottom:1px solid var(--line,#e1e5db)}
.library-row{display:flex;align-items:center;gap:14px;padding:18px 20px;border-bottom:1px solid var(--line,#e1e5db)}
.library-row:last-child{border-bottom:0}
.library-row>div{flex:1;min-width:0}
.library-row strong{display:block;font-size:14px;font-weight:500;overflow-wrap:anywhere}
.library-row .muted{display:block;font-size:11px;margin-top:4px}
.empty-state{padding:44px 24px;text-align:center;color:#7b8874}
.empty-state h2{font-size:20px;color:#52634b}
.editor{padding:24px}
.editor label{font-size:13px;margin-bottom:16px}
.editor input,.editor textarea{margin-top:7px}
.editor summary{cursor:pointer;font-size:12px;color:#62765a}
.editor .markdown{margin-top:10px;font-size:13px}
.actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.import{padding:24px;display:flex;flex-direction:column;gap:14px}
.import textarea{margin-top:7px}
.import label{font-size:13px}
.preview-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.preview-item{border:1px solid var(--line,#e1e5db);border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:10px;background:#fbfcf7}
.preview-row{display:flex;align-items:center;gap:10px;font-size:13px}
.preview-item label{font-size:12px;color:#62765a}
.preview-item input,.preview-item textarea{margin-top:5px}
.duplicate{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 12px;background:#f2f4ea;border-radius:8px;font-size:12px}
.radio{display:inline-flex;align-items:center;gap:6px}
.radio input{width:16px;height:16px;accent-color:var(--green,#28594b);margin-top:0}
.warn{margin:0;padding:9px 12px;background:#fbf0e7;color:#8a5a34;border-radius:8px;font-size:12px}
.confirm-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 16px;background:#e8eee1;border-radius:10px;font-size:13px}
.confirm-bar select{width:auto;max-width:300px;min-height:40px}
@media(max-width:760px){
  .library .section-heading{flex-direction:column;align-items:flex-start;gap:10px}
  .library-tools{gap:10px}
  .source-label select{min-width:0}
  .selection-bar{gap:8px}
  .selection-bar select{max-width:none;width:100%}
  .library-row{padding:14px}
  .editor,.import{padding:16px}
  .confirm-bar select{max-width:none;width:100%}
}
</style>