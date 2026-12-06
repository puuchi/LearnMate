<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { errorMessage, rpc } from '../../lib/supabase'
import { useWriteRequest } from '../../lib/useWriteRequest'
import type { LearningState, Member, Question, RpcArgs, RpcResult } from '../../lib/types'
import { renderMarkdown } from '../../lib/markdown'
import { parseMarkdown, parseTagText } from './parser'
import { useImportDraft } from './useImportDraft'

const props = defineProps<{ spaceId: string; role: Member; members: Member[] }>()
const emit = defineEmits<{ changed: []; busy: [value: boolean] }>()

// 共享契约由 types.ts 维护：题目带可编辑标签与各成员的学习档位。
type LibraryQuestion = Question & { tags?: string[]; learning_states?: LearningState[] }

type LibraryWrite =
  | { kind: 'save'; payload: RpcArgs<'space_save_question'>; label: string }
  | { kind: 'mark'; spaceId: string; roles: string[]; questionIds: string[]; requestIds: string[] }
  | { kind: 'import'; payload: RpcArgs<'space_confirm_import'> }
type LibraryResult =
  | { kind: 'save'; saved: Question; label: string }
  | { kind: 'mark'; questionIds: string[]; count: number }
  | { kind: 'import'; result: RpcResult<'space_confirm_import'> }
const write = useWriteRequest<LibraryWrite, LibraryResult>({
  async execute(command) {
    if (command.kind === 'save') return { kind: 'save', saved: await rpc('space_save_question', command.payload), label: command.label }
    if (command.kind === 'import') return { kind: 'import', result: await rpc('space_confirm_import', command.payload) }
    let count = 0
    for (let index = 0; index < command.roles.length; index++) {
      const result = await rpc('space_mark_learned', { p_space: command.spaceId, p_role: command.roles[index],
        p_question_ids: command.questionIds, p_request_id: command.requestIds[index] })
      count += result.count
    }
    return { kind: 'mark', questionIds: command.questionIds, count }
  },
  onAttempt() { error.value = '' },
  async onSuccess(_command, result) {
    if (result.kind === 'save') {
      if (editor.value?.id === result.saved.id) editor.value = null
      notice.value = `已保存「${result.label}」。保存不会创建学习进度，需要时再加入学习。`
    } else if (result.kind === 'mark') {
      selected.value = []
      notice.value = `已加入 ${result.count} 条学习记录。重复加入不会重置原有档位或到期日。`
    } else {
      draft.confirmed()
      notice.value = `已导入 ${result.result.count} 题，新增 ${result.result.learned_count} 条学习记录。`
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
const pendingSave = computed(() => !busy.value && write.pending.value?.kind === 'save' ? write.pending.value : null)
const uncertainMark = computed(() => !busy.value && write.pending.value?.kind === 'mark' ? write.pending.value : null)
const pendingImport = computed(() => !busy.value && write.pending.value?.kind === 'import' ? write.pending.value.payload : null)
const importing = computed(() => busy.value && write.pending.value?.kind === 'import')

let alive = true
let contextToken = 0
onUnmounted(() => { alive = false; contextToken++ })

const library = ref<LibraryQuestion[]>([])
const spaceTags = ref<string[]>([])
const loading = ref(false)
const error = ref('')
const notice = ref('')

/** 已有标签：空间标签 + 题库里已出现的标签，用于筛选和建议，不引入 AI。 */
const knownTags = computed(() => {
  const seen = new Map<string, string>()
  for (const tag of [...spaceTags.value, ...library.value.flatMap(question => question.tags ?? [])]) {
    const name = tag.trim()
    const key = name.toLowerCase()
    if (name && !seen.has(key)) seen.set(key, name)
  }
  return [...seen.values()].sort((left, right) => left.localeCompare(right, 'zh'))
})

const draft = useImportDraft(() => library.value, (kind, message) => {
  if (kind === 'error') error.value = message
  else notice.value = message
}, { existingTags: () => knownTags.value })
const { importOpen, pasteText, originalPaste, preview, previewWarnings, learners,
  parseTyped, mergeSelected, splitItem, updateTags, addTag, removeTag, recheck } = draft
const search = ref('')
const sourceFilter = ref<string>('')
const tagFilter = ref('')
const selected = ref<string[]>([])
const markScope = ref<'self' | 'all'>('self')
const sampleText = ref('')
const sampleExpected = ref('')
const sampleResult = ref('')

function memberName(id: string): string {
  return props.members.find(member => member.id === id)?.nickname ?? '未知角色'
}

function uploaderText(question: LibraryQuestion): string {
  const ids = Array.isArray(question.uploaded_by) ? question.uploaded_by : []
  return ids.length ? ids.map(memberName).join('、') : '未记录上传人'
}

function tagsOf(question: LibraryQuestion | undefined): string[] {
  return Array.isArray(question?.tags) ? question.tags : []
}

function stageText(question: LibraryQuestion): string {
  const state = (question.learning_states ?? []).find(item => item.role_id === props.role.id)
  if (!state) return '未加入学习'
  return state.reinforcement ? `第 ${state.stage} 档，巩固中` : `第 ${state.stage} 档`
}

function reviewText(question: LibraryQuestion): string {
  const roles = (question.learning_states ?? []).map(state => state.role_id)
  return roles.length ? `${roles.map(memberName).join('、')} 在学习` : '还没有人加入学习'
}

const visible = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  return library.value.filter(question => {
    if (sourceFilter.value && !(question.uploaded_by ?? []).includes(sourceFilter.value)) return false
    if (tagFilter.value && !tagsOf(question).includes(tagFilter.value)) return false
    if (!keyword) return true
    return question.title.toLowerCase().includes(keyword)
  })
})

const selectedWithoutAnswer = computed(() => selected.value.filter(id => {
  const question = library.value.find(item => item.id === id)
  return !!question && !question.answer_markdown.trim()
}).length)

let readSeq = 0
async function load() {
  const token = contextToken
  const seq = ++readSeq
  loading.value = true
  try {
    const [data, tags] = await Promise.all([
      rpc('space_library', { p_space: props.spaceId, p_source: null }),
      rpc('space_tags', { p_space: props.spaceId }).catch(() => [] as string[]),
    ])
    // 较早的读取即使晚到也不能覆盖较新的题库。
    if (!alive || token !== contextToken || seq !== readSeq) return
    library.value = Array.isArray(data) ? data : []
    spaceTags.value = Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : []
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
  tagFilter.value = ''
  write.reset()
  error.value = ''
  notice.value = ''
  editor.value = null
  draft.reset()
  if (props.spaceId) void load()
})

function toggleAll(value: boolean) {
  selected.value = value ? visible.value.map(question => question.id) : []
}

function toggleTagFilter(tag: string) {
  tagFilter.value = tagFilter.value === tag ? '' : tag
}

/* ---------- 新增 / 编辑 ---------- */

interface EditorState {
  id: string
  isNew: boolean
  title: string
  answer: string
  source: string
  tagsText: string
  version: number | null
  requestId: string
  signature: string
}

const editor = ref<EditorState | null>(null)

function signatureOf(state: { title: string; answer: string; source: string; tagsText: string }): string {
  return JSON.stringify([state.title, state.answer, state.source, state.tagsText])
}

function openEditor(question?: LibraryQuestion) {
  const source = question?.source ?? ''
  const state: EditorState = {
    id: question?.id ?? crypto.randomUUID(),
    isNew: !question,
    title: question?.title ?? '',
    answer: question?.answer_markdown ?? '',
    source,
    tagsText: tagsOf(question).join(' '),
    version: question?.version ?? null,
    requestId: crypto.randomUUID(),
    signature: '',
  }
  state.signature = signatureOf(state)
  editor.value = state
  error.value = ''
  notice.value = ''
}

function toggleEditorTag(tag: string) {
  const state = editor.value
  if (!state) return
  const tags = parseTagText(state.tagsText)
  state.tagsText = (tags.includes(tag) ? tags.filter(item => item !== tag) : [...tags, tag]).join(' ')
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
    p_tags: parseTagText(state.tagsText),
    p_expected_version: state.version,
    p_request_id: state.requestId,
  }
  await sendSave(payload, state.title.trim())
}

async function retrySave() { if (pendingSave.value) await write.retry() }

/* ---------- 加入学习 ---------- */

async function sendMark(roles: string[], questionIds: string[], requestIds: string[]) {
  await write.start({ kind: 'mark', spaceId: props.spaceId, roles, questionIds, requestIds })
}

async function markLearned() {
  if (busy.value) return
  const ids = selected.value.slice()
  if (!ids.length) {
    error.value = '先勾选要加入学习的题。'
    return
  }
  const roles = markScope.value === 'all' ? props.members.map(member => member.id) : [props.role.id]
  await sendMark(roles, ids, roles.map(() => crypto.randomUUID()))
}

async function retryMark() { if (uncertainMark.value) await write.retry() }

/* ---------- 粘贴导入 ---------- */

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
  draft.accept(clip)
}

function onPaste(event: ClipboardEvent) {
  const data = event.clipboardData
  if (!data) return
  const html = data.getData('text/html')
  const text = data.getData('text/plain')
  if (!html && !text) return
  event.preventDefault()
  error.value = ''
  draft.accept({ html, text })
}

async function confirmImport() {
  if (busy.value) return
  const payload = draft.toPayload(props.spaceId, props.role.id, props.members.map(member => member.id))
  if (payload) await write.start({ kind: 'import', payload })
}

async function retryImport() { if (pendingImport.value) await write.retry() }

function closeImport() {
  if (locked.value) return
  draft.close()
}

/** 可选的样例入口：用真实片段和期望题名验证解析规则，不阻止正常导入。 */
function runSample() {
  const items = parseMarkdown(sampleText.value)
  const titles = items.map(item => item.title.trim() || '（待确认片段）')
  const expected = sampleExpected.value.split('\n').map(line => line.trim()).filter(Boolean)
  const same = expected.length === titles.length && expected.every((title, index) => title === titles[index])
  sampleResult.value = `${same ? '与期望一致' : '与期望不一致'}：识别 ${titles.length} 题 → ${titles.join(' / ') || '无'}`
}
// 合成锁：未确认的写入结果同时冻结导入草稿，避免在结果未知时追加或换批次。
watch(locked, value => { draft.setFrozen(value); emit('busy', value) }, { flush: 'sync' })
</script>

<template>
  <section class="library">
    <div class="section-heading">
      <div>
        <h1>题库</h1>
        <p class="muted role-line">上传角色：<strong>{{ role.nickname }}</strong>。新题和导入的题都记在这个角色名下；加入学习单独保存，编辑别人的题不会改变上传人或学习关系。</p>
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
      <label>答案（Markdown，可留空）<textarea v-model="editor.answer" rows="9" :disabled="locked"></textarea></label>
      <label>来源<input v-model="editor.source" :disabled="locked" placeholder="例如 语雀、Obsidian" /></label>
      <label>标签（可留空，空格或逗号分隔）<input v-model="editor.tagsText" :disabled="locked" placeholder="例如 数据库 事务" /></label>
      <div v-if="knownTags.length" class="tag-suggestions">
        <span class="muted">已有标签：</span>
        <button v-for="tag in knownTags" :key="tag" type="button" class="tag" :disabled="locked" @click="toggleEditorTag(tag)">+ {{ tag }}</button>
      </div>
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
        <span class="sr-only">按上传人筛选</span>
        <select v-model="sourceFilter" :disabled="locked">
          <option value="">全部上传人</option>
          <option v-for="member in members" :key="member.id" :value="member.id">{{ member.nickname }}上传的</option>
        </select>
      </label>
      <label class="tag-label">
        <span class="sr-only">按标签筛选</span>
        <select v-model="tagFilter" :disabled="locked">
          <option value="">全部标签</option>
          <option v-for="tag in knownTags" :key="tag" :value="tag">{{ tag }}</option>
        </select>
      </label>
      <span class="muted">共 {{ visible.length }} 题</span>
      <button type="button" class="text-button" :disabled="locked" @click="importOpen = !importOpen">{{ importOpen ? '收起粘贴导入' : '粘贴语雀题目' }}</button>
    </div>

    <div v-if="selected.length" class="selection-bar">
      <span>已选 {{ selected.length }} 题<template v-if="selectedWithoutAnswer">（{{ selectedWithoutAnswer }} 题答案为空，不影响加入学习）</template></span>
      <select v-model="markScope" aria-label="加入谁的学习" :disabled="locked">
        <option value="self">{{ role.nickname }}加入学习</option>
        <option value="all">空间里所有成员都加入</option>
      </select>
      <button class="primary" type="button" :disabled="locked" @click="markLearned">{{ markScope === 'all' ? '为全部成员加入学习' : '加入我的学习' }}</button>
      <button type="button" class="text-button" :disabled="locked" @click="selected = []">取消选择</button>
    </div>

    <div class="panel question-list">
      <div v-if="loading && !library.length" class="empty-state">正在读取题库…</div>
      <div v-else-if="!visible.length" class="empty-state">
        <h2>{{ search || sourceFilter || tagFilter ? '没有匹配的题目' : '题库还是空的' }}</h2>
      </div>
      <template v-else>
        <div class="list-top">
          <button type="button" class="text-button" :disabled="locked" @click="toggleAll(selected.length === 0)">全选当前列表</button>
        </div>
        <div v-for="question in visible" :key="question.id" class="library-row">
          <input
            v-model="selected"
            type="checkbox"
            :value="question.id"
            :aria-label="`选择 ${question.title}`"
            :disabled="locked"
          />
          <div>
            <strong>{{ question.title }}</strong>
            <span class="muted">{{ uploaderText(question) }} 上传 · 版本 {{ question.version }}<template v-if="question.source"> · 来源 {{ question.source }}</template></span>
            <span class="muted">{{ role.nickname }}：{{ stageText(question) }} · {{ reviewText(question) }}</span>
            <span v-if="tagsOf(question).length" class="tag-list">
              <button v-for="tag in tagsOf(question)" :key="tag" type="button" class="tag" :class="{ active: tagFilter === tag }" :disabled="locked" @click="toggleTagFilter(tag)">{{ tag }}</button>
            </span>
            <span v-if="!question.answer_markdown.trim()" class="muted">答案为空，随时可以加入学习</span>
          </div>
          <button type="button" class="text-button" :disabled="locked" @click="openEditor(question)">编辑</button>
        </div>
      </template>
    </div>

    <section v-if="importOpen" class="panel import">
      <div class="section-heading">
        <h2>粘贴题目（语雀 / Obsidian / 纯文本）</h2>
        <span class="muted">上传角色：{{ role.nickname }}</span>
      </div>
      <p class="muted hint">连续粘贴会追加到同一批预览：已改过的题名、答案、标签和条目标识都保留到确认完成。</p>
      <div class="actions">
        <button type="button" class="secondary" :disabled="locked" @click="pasteFromClipboard">读剪贴板</button>
        <button type="button" class="text-button" :disabled="locked" @click="closeImport">关闭导入</button>
      </div>
      <label>粘贴内容（可直接按 Ctrl+V，随后解析并追加到当前预览）
        <textarea
          v-model="pasteText"
          rows="6"
          :disabled="locked"
          placeholder="粘贴语雀或 Obsidian 里复制的内容；有 HTML 时优先用它的标题结构"
          @paste="onPaste"
        ></textarea>
      </label>
      <div class="actions">
        <button type="button" class="secondary" :disabled="locked || !pasteText.trim()" @click="parseTyped">解析预览</button>
        <span v-if="originalPaste" class="muted">原始粘贴保留到确认成功，共 {{ originalPaste.length }} 字。</span>
      </div>

      <p v-for="warning in previewWarnings" :key="warning" class="warn">{{ warning }}</p>

      <details class="sample">
        <summary>可选：用样例校验解析规则</summary>
        <label>输入样例
          <textarea v-model="sampleText" rows="3" :disabled="locked" placeholder="粘贴一段真实笔记片段"></textarea>
        </label>
        <label>期望题名（一行一题）
          <textarea v-model="sampleExpected" rows="2" :disabled="locked" placeholder="什么是事务？"></textarea>
        </label>
        <div class="actions">
          <button type="button" class="secondary" :disabled="locked || !sampleText.trim()" @click="runSample">用样例校验解析</button>
          <span v-if="sampleResult" class="muted" role="status">{{ sampleResult }}</span>
        </div>
      </details>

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
            <span v-if="item.pendingTitle" class="pending">待确认片段：填写题名后才能导入</span>
            <span class="muted">{{ item.answer.trim() ? '有答案' : '答案为空，可导入也可加入学习' }}</span>
          </div>
          <label>题名
            <input v-model="item.title" :disabled="locked" :placeholder="item.pendingTitle ? '填写题名后才能导入' : ''" @change="recheck" />
          </label>
          <label>来源<input v-model="item.source" :disabled="locked" /></label>
          <label>标签（可删改、可留空）
            <input :value="item.tagText" :disabled="locked" @input="updateTags(index, ($event.target as HTMLInputElement).value)" />
          </label>
          <div v-if="item.tags.length" class="tag-list">
            <button v-for="tag in item.tags" :key="tag" type="button" class="tag" :disabled="locked" @click="removeTag(index, tag)">{{ tag }} ×</button>
          </div>
          <div v-if="item.tagSuggestions.length" class="tag-suggestions">
            <span class="muted">已有标签建议：</span>
            <button v-for="tag in item.tagSuggestions" :key="tag" type="button" class="tag" :disabled="locked" @click="addTag(index, tag)">+ {{ tag }}</button>
          </div>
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
            <span class="muted"><template v-if="item.existing">题库同名题「{{ item.existing.title }}」版本 {{ item.existing.version }}</template><template v-else>本次预览前面已有同名题</template>：</span>
            <label class="radio"><input v-model="item.choice" type="radio" value="reuse" :disabled="locked || !item.existing" />复用已有题</label>
            <label class="radio"><input v-model="item.choice" type="radio" value="update" :disabled="locked || !item.existing" />更新内容（版本 {{ item.existing?.version ?? '-' }}）</label>
            <label class="radio"><input v-model="item.choice" type="radio" value="create" :disabled="locked" />保存为异题</label>
            <label v-if="item.choice === 'create'" class="radio"><input v-model="item.allowDuplicate" type="checkbox" :disabled="locked" />确认保留为同名异题</label>
          </div>
        </article>

        <div class="confirm-bar">
          <label>加入学习
            <select v-model="learners" :disabled="locked">
              <option value="self">{{ role.nickname }}加入学习（默认）</option>
              <option value="all">空间里所有成员都加入学习</option>
            </select>
          </label>
          <button class="primary" type="button" :disabled="locked" @click="confirmImport">{{ importing ? '导入中…' : '确认导入' }}</button>
          <button v-if="pendingImport" type="button" class="secondary" :disabled="busy" @click="retryImport">用原请求重试导入</button>
          <span class="muted">上传者 {{ role.nickname }} 由服务端自动加入学习；确认后按固定批次和题目 ID 提交，重试不会重复造题。</span>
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
.source-label,.tag-label{width:auto}
.source-label select,.tag-label select{width:auto;min-height:40px}
.selection-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;background:#e8eee1;border-radius:10px;font-size:13px}
.selection-bar select{width:auto;max-width:280px;min-height:40px}
.question-list{padding:0}
.list-top{padding:10px 20px;border-bottom:1px solid var(--line,#e1e5db)}
.library-row{display:flex;align-items:flex-start;gap:14px;padding:18px 20px;border-bottom:1px solid var(--line,#e1e5db)}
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
.hint{margin:0;font-size:12px}
.preview-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.preview-item{border:1px solid var(--line,#e1e5db);border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:10px;background:#fbfcf7}
.preview-row{display:flex;align-items:center;gap:10px;font-size:13px;flex-wrap:wrap}
.preview-item label{font-size:12px;color:#62765a}
.preview-item input,.preview-item textarea{margin-top:5px}
.pending{padding:3px 8px;border-radius:8px;background:#fbf0e7;color:#8a5a34;font-size:12px}
.duplicate{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 12px;background:#f2f4ea;border-radius:8px;font-size:12px}
.radio{display:inline-flex;align-items:center;gap:6px}
.radio input{width:16px;height:16px;accent-color:var(--green,#28594b);margin-top:0}
.warn{margin:0;padding:9px 12px;background:#fbf0e7;color:#8a5a34;border-radius:8px;font-size:12px}
.tag-list{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px}
.tag-suggestions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px}
.tag{padding:2px 8px;border-radius:999px;border:1px solid #cfd8c2;background:#f4f7ec;color:#42553a;font-size:11px;cursor:pointer}
.tag.active{background:#28594b;border-color:#28594b;color:#fff}
.sample summary{cursor:pointer;font-size:12px;color:#62765a}
.sample label{display:block;margin-top:8px}
.confirm-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 16px;background:#e8eee1;border-radius:10px;font-size:13px}
.confirm-bar select{width:auto;max-width:300px;min-height:40px}
@media(max-width:760px){
  .library .section-heading{flex-direction:column;align-items:flex-start;gap:10px}
  .library-tools{gap:10px}
  .source-label select,.tag-label select{min-width:0}
  .selection-bar{gap:8px}
  .selection-bar select{max-width:none;width:100%}
  .library-row{padding:14px}
  .editor,.import{padding:16px}
  .confirm-bar select{max-width:none;width:100%}
}
</style>