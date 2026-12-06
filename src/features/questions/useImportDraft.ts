import { ref } from 'vue'
import type { ImportItem, Question, RpcArgs } from '../../lib/types'
import { mergeParsed, normalizeTitle, parseMarkdown, parsePaste, parseTagText, splitParsed, uniqueTags, type ParsedQuestion } from './parser'

export interface ImportPreviewItem {
  key: string; newId: string; title: string; answer: string; source: string
  tags: string[]; tagText: string; tagSuggestions: string[]
  baseWarnings: string[]; warnings: string[]
  include: boolean; choice: 'create' | 'reuse' | 'update'
  existing: { id: string; title: string; version: number } | null
  allowDuplicate: boolean; batchDuplicate: boolean; mergeSelected: boolean; splitAt: number
  /** 没有可靠边界，题名必须人工确认。 */
  pendingTitle: boolean
}

export interface ImportDraftOptions {
  /** 空间里已有的标签：只做匹配建议，不引入 AI。 */
  existingTags?: () => string[]
}

/** 一个导入批次的本地草稿。无网络、无授权、无跨模块状态。 */
export function useImportDraft(library: () => Question[], report: (kind: 'error' | 'notice', message: string) => void, options: ImportDraftOptions = {}) {
  const importOpen = ref(false)
  const pasteText = ref('')
  const originalPaste = ref('')
  const preview = ref<ImportPreviewItem[]>([])
  const batchId = ref('')
  const previewWarnings = ref<string[]>([])
  // 新增导入默认学习自己；需要时可追加给空间里所有成员，不再写死「两人」。
  const learners = ref<'self' | 'all'>('self')
  // 写入结果未确认时冻结草稿：只能重试原请求，不能追加或换批次。
  const frozen = ref(false)
  // 输入框里已经被解析过的原文：再次解析只追加新增的一段，不重写既有条目。
  let typedConsumed = ''

  function spaceTags(): string[] {
    try {
      return (options.existingTags?.() ?? []).filter(tag => typeof tag === 'string' && tag.trim()).map(tag => tag.trim())
    } catch { return [] }
  }
  function tagSuggestionsFor(item: ImportPreviewItem): string[] {
    const applied = new Set(item.tags.map(tag => tag.toLowerCase()))
    return spaceTags().filter(tag => !applied.has(tag.toLowerCase())).slice(0, 8)
  }
  function existingFor(title: string) {
    const key = normalizeTitle(title)
    const found = key ? library().find(question => normalizeTitle(question.title) === key) : null
    return found ? { id: found.id, title: found.title, version: found.version } : null
  }
  function rotateBatch() { batchId.value = crypto.randomUUID() }

  /** 重算同名题处理、警告与标签建议；不改动人工修改过的标题、答案和标签。 */
  function recheck() {
    const seen = new Set<string>()
    for (const item of preview.value) {
      const key = normalizeTitle(item.title)
      const matched = existingFor(item.title)
      // 复用/更新一旦绑定目标，追加或刷新题库不得静默换 ID、刷新预览版本。
      const existing = item.choice !== 'create' && item.existing ? item.existing : matched
      item.existing = existing
      if (item.title.trim()) item.pendingTitle = false
      item.batchDuplicate = !!key && seen.has(key)
      if (key) seen.add(key)
      if (!existing && item.choice !== 'create') item.choice = 'create'
      item.warnings = [
        ...item.baseWarnings,
        ...(matched ? [`题库里已有同名题「${matched.title}」（版本 ${matched.version}）：请选择复用、更新答案或保存为异题。`] : []),
        ...(item.choice !== 'create' && existing && matched?.id !== existing.id ? [`已绑定${item.choice === 'update' ? '更新' : '复用'}目标「${existing.title}」（预览版本 ${existing.version}），不会因改名或追加而自动换题。`] : []),
        ...(item.batchDuplicate ? ['本次预览前面有同名题：请选择合并，或确认保存为异题。'] : []),
      ]
      item.tagSuggestions = tagSuggestionsFor(item)
    }
  }

  function appendParsed(items: ParsedQuestion[]): boolean {
    if (!items.length) { report('error', '没有识别到可导入的内容，请检查粘贴内容。'); return false }
    const offset = preview.value.length
    const created = items.map((item, index): ImportPreviewItem => {
      const existing = existingFor(item.title)
      const tags = (item.tags ?? []).slice()
      const warnings = item.warnings.slice()
      return {
        key: `${offset + index}-${crypto.randomUUID()}`, newId: crypto.randomUUID(),
        title: item.title, answer: item.answer, source: item.source || '',
        tags, tagText: tags.join(' '), tagSuggestions: [],
        baseWarnings: warnings, warnings: warnings.slice(), include: true,
        choice: existing ? 'reuse' : 'create', existing, allowDuplicate: false,
        batchDuplicate: false, mergeSelected: false, splitAt: item.answer.length,
        pendingTitle: !!item.pendingTitle,
      }
    })
    // 追加到同一批预览：已有条目的 ID 和人工修改原样保留。
    preview.value = [...preview.value, ...created]
    rotateBatch()
    recheck()
    return true
  }

  function ensureAppendable(): boolean {
    if (frozen.value) {
      report('error', '上一次写入结果还没确认：先重试或刷新，暂时不能再追加内容。')
      return false
    }
    return true
  }

  function accept(input: { html: string; text: string }): boolean {
    if (!ensureAppendable()) return false
    const result = parsePaste({ html: input.html, text: input.text })
    const text = input.text.replace(/\r\n?/g, '\n').trim()
    if (text) { pasteText.value = text; typedConsumed = text }
    // 剪贴板 HTML 只用这一次：之后只看输入框里的纯文本，旧 HTML 不会再覆盖手改内容。
    if (!result.items.length) { report('error', result.warnings.join(' ') || '剪贴板里没有可导入的文字。'); return false }
    previewWarnings.value = [...new Set([...previewWarnings.value, ...result.warnings])]
    const raw = (input.text || input.html).trim()
    if (raw) originalPaste.value = originalPaste.value ? `${originalPaste.value}\n${raw}` : raw
    return appendParsed(result.items)
  }

  function parseTyped(): boolean {
    if (!ensureAppendable()) return false
    const text = pasteText.value.replace(/\r\n?/g, '\n').trim()
    if (!text) { report('error', '输入框里没有可解析的文字。'); return false }
    if (text === typedConsumed) { report('notice', '这段文字已经在预览里了，没有新增内容。'); return false }
    // 同一段文字不重复追加；在输入框里续写时只解析新增的一段，改写过则整段作为新内容。
    let fresh = typedConsumed && text.startsWith(typedConsumed) ? text.slice(typedConsumed.length) : text
    if (!fresh.trim()) { report('notice', '这段文字已经在预览里了，没有新增内容。'); return false }
    // 只解析纯文本：不读取旧剪贴板 HTML，也不重新解析已经进入预览的条目。
    const items = parseMarkdown(fresh)
    if (!items.length) { report('error', '没有识别到可导入的内容，请检查粘贴内容。'); return false }
    typedConsumed = text
    const raw = fresh.trim()
    originalPaste.value = originalPaste.value ? `${originalPaste.value}\n${raw}` : raw
    return appendParsed(items)
  }

  function updateTags(index: number, text: string) {
    const item = preview.value[index]
    if (!item) return
    item.tagText = text
    item.tags = parseTagText(text)
    item.tagSuggestions = tagSuggestionsFor(item)
  }
  function addTag(index: number, tag: string) {
    const item = preview.value[index]
    if (!item) return
    item.tags = uniqueTags([...item.tags, tag])
    item.tagText = item.tags.join(' ')
    item.tagSuggestions = tagSuggestionsFor(item)
  }
  function removeTag(index: number, tag: string) {
    const item = preview.value[index]
    if (!item) return
    item.tags = item.tags.filter(current => current !== tag)
    item.tagText = item.tags.join(' ')
    item.tagSuggestions = tagSuggestionsFor(item)
  }

  function mergeSelected() {
    const indexes = preview.value.map((item, index) => item.mergeSelected ? index : -1).filter(index => index >= 0)
    if (indexes.length < 2) { report('error', '请勾选两道以上相邻的题再合并。'); return }
    if (!indexes.every((index, position) => position === 0 || index === indexes[position - 1] + 1)) {
      report('error', '只能合并相邻的题。'); return
    }
    const first = preview.value[indexes[0]]
    const merged = mergeParsed(first, indexes.slice(1).map(index => preview.value[index]))
    first.title = merged.title
    first.answer = merged.answer
    first.tags = merged.tags ?? []
    first.tagText = first.tags.join(' ')
    first.baseWarnings = merged.warnings.slice()
    first.warnings = merged.warnings.slice()
    first.pendingTitle = !!merged.pendingTitle || !first.title.trim()
    first.mergeSelected = false
    preview.value = preview.value.filter((_, index) => !indexes.slice(1).includes(index))
    rotateBatch()
    recheck()
    report('notice', '已合并相邻题，确认前仍可继续修改。')
  }

  function splitItem(index: number) {
    const item = preview.value[index]
    const parts = splitParsed(item, item.splitAt)
    if (!parts) { report('error', '请在答案中选好分割位置，前后都要有内容。'); return }
    const next = preview.value.slice()
    next.splice(index, 1, { ...item, answer: parts[0].answer, warnings: parts[0].warnings.slice(), baseWarnings: parts[0].warnings.slice() })
    const existing = existingFor(parts[1].title)
    const tags = (parts[1].tags ?? []).slice()
    next.splice(index + 1, 0, { ...item, key: `${index}-${crypto.randomUUID()}`, newId: crypto.randomUUID(),
      title: parts[1].title, answer: parts[1].answer, tags, tagText: tags.join(' '), tagSuggestions: [],
      baseWarnings: parts[1].warnings.slice(), warnings: parts[1].warnings.slice(),
      existing, choice: existing ? 'reuse' : 'create', allowDuplicate: false, batchDuplicate: false,
      mergeSelected: false, splitAt: parts[1].answer.length, pendingTitle: false })
    preview.value = next
    rotateBatch()
    recheck()
    report('notice', '已拆分为两道题，确认前仍可继续修改。')
  }

  function toPayload(spaceId: string, roleId: string, memberIds: string[]): RpcArgs<'space_confirm_import'> | null {
    const included = preview.value.filter(item => item.include)
    if (!included.length) { report('error', '没有勾选要导入的题目。'); return null }
    const untitled = included.filter(item => !item.title.trim())
    if (untitled.length) {
      const numbers = untitled.map(item => preview.value.indexOf(item) + 1).join('、')
      report('error', `第 ${numbers} 题还没有题名：待确认片段需要先填写题名，或取消勾选。`)
      return null
    }
    const seen = new Set<string>()
    for (const item of included) {
      const key = normalizeTitle(item.title)
      const duplicate = !!key && seen.has(key)
      if (key) seen.add(key)
      if (item.choice === 'create' && !item.allowDuplicate && (!!item.existing || duplicate)) {
        report('error', '有同名题还没决定：请选择复用、更新答案，或明确勾选保存为异题。')
        return null
      }
    }
    const items = included.map(item => {
      const result: ImportItem = {
        id: item.choice === 'create' ? item.newId : item.existing?.id ?? item.newId,
        title: item.title.trim(),
        answer_markdown: item.answer,
        source: item.source.trim() || null,
        action: item.choice,
        expected_version: item.choice === 'create' ? null : item.existing?.version ?? null,
      }
      // 复用已有题时不改它原有的标签；新建或更新时提交完整目标标签列表。
      if (item.choice !== 'reuse') result.tags = item.tags.slice()
      if (item.choice === 'create' && item.allowDuplicate) result.allow_duplicate = true
      return result
    })
    return {
      p_space: spaceId,
      p_uploader: roleId,
      p_batch_id: batchId.value || crypto.randomUUID(),
      p_items: items,
      // 上传者由服务端自动加入学习；这里只传额外要学习的成员。
      p_learners: learners.value === 'all' ? memberIds.slice() : [roleId],
    }
  }
  function setFrozen(value: boolean) { frozen.value = value }
  // 与现有生命周期一致：角色切换清空预览；关闭保留输入；成功确认后才清空输入。
  function reset() { preview.value = []; originalPaste.value = ''; batchId.value = ''; typedConsumed = '' }
  function close() { importOpen.value = false; preview.value = []; previewWarnings.value = []; batchId.value = ''; typedConsumed = '' }
  function confirmed() {
    close(); originalPaste.value = ''; pasteText.value = ''
  }
  return { importOpen, pasteText, originalPaste, preview, previewWarnings, learners, frozen,
    accept, parseTyped, updateTags, addTag, removeTag, recheck, mergeSelected, splitItem, setFrozen,
    toPayload, reset, close, confirmed }
}