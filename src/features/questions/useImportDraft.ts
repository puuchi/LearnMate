import { ref } from 'vue'
import type { ImportItem, Question, RpcArgs } from '../../lib/types'
import { mergeParsed, normalizeTitle, parsePaste, splitParsed } from './parser'

interface PreviewItem {
  key: string; newId: string; title: string; answer: string; source: string; warnings: string[]
  include: boolean; choice: 'create' | 'reuse' | 'update'
  existing: { id: string; title: string; version: number } | null
  allowDuplicate: boolean; batchDuplicate: boolean; mergeSelected: boolean; splitAt: number
}

/** 一个导入批次的本地草稿。无网络、无授权、无跨模块状态。 */
export function useImportDraft(library: () => Question[], report: (kind: 'error' | 'notice', message: string) => void) {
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
    const found = key ? library().find(question => normalizeTitle(question.title) === key) : null
    return found ? { id: found.id, title: found.title, version: found.version } : null
  }
  function buildPreview() {
    const result = parsePaste({ html: pasteHtml.value, text: pasteText.value })
    previewWarnings.value = result.warnings.slice()
    batchId.value = crypto.randomUUID()
    const seen = new Set<string>()
    preview.value = result.items.map((item, index) => {
      const key = normalizeTitle(item.title)
      const existing = existingFor(item.title)
      const batchDuplicate = !!key && seen.has(key)
      if (key) seen.add(key)
      const warnings = item.warnings.slice()
      if (existing) warnings.push(`题库里已有同名题「${existing.title}」（版本 ${existing.version}）：请选择复用、更新答案或保存为异题。`)
      if (batchDuplicate) warnings.push('本次粘贴中前面有同名题：请选择合并，或确认保存为异题。')
      return { key: `${index}-${crypto.randomUUID()}`, newId: crypto.randomUUID(), title: item.title,
        answer: item.answer, source: item.source || '语雀', warnings, include: true,
        choice: existing ? 'reuse' : 'create', existing, allowDuplicate: false,
        batchDuplicate, mergeSelected: false, splitAt: item.answer.length }
    })
  }
  function accept(input: { html: string; text: string }) {
    pasteHtml.value = input.html; pasteText.value = input.text
    originalPaste.value = input.text || input.html
    buildPreview()
  }
  function parseTyped() { originalPaste.value = pasteText.value || pasteHtml.value; buildPreview() }

  function mergeSelected() {
    const indexes = preview.value.map((item, index) => item.mergeSelected ? index : -1).filter(index => index >= 0)
    if (indexes.length < 2) { report('error', '请勾选两道以上相邻的题再合并。'); return }
    if (!indexes.every((index, position) => position === 0 || index === indexes[position - 1] + 1)) {
      report('error', '只能合并相邻的题。'); return
    }
    const first = preview.value[indexes[0]]
    const merged = mergeParsed(first, indexes.slice(1).map(index => preview.value[index]))
    first.title = merged.title; first.answer = merged.answer; first.warnings = merged.warnings; first.mergeSelected = false
    preview.value = preview.value.filter((_, index) => !indexes.slice(1).includes(index))
    report('notice', '已合并相邻题，确认前仍可继续修改。')
  }
  function splitItem(index: number) {
    const item = preview.value[index]
    const parts = splitParsed(item, item.splitAt)
    if (!parts) { report('error', '请在答案中选好分割位置，前后都要有内容。'); return }
    const next = preview.value.slice()
    next.splice(index, 1, { ...item, answer: parts[0].answer, warnings: parts[0].warnings })
    const existing = existingFor(parts[1].title)
    next.splice(index + 1, 0, { ...item, key: `${index}-${crypto.randomUUID()}`, newId: crypto.randomUUID(),
      title: parts[1].title, answer: parts[1].answer, warnings: parts[1].warnings,
      existing, choice: existing ? 'reuse' : 'create' })
    preview.value = next
    report('notice', '已拆分为两道题，确认前仍可继续修改。')
  }
  function toPayload(spaceId: string, roleId: string, memberIds: string[]): RpcArgs<'space_confirm_import'> | null {
    const included = preview.value.filter(item => item.include)
    if (!included.length) { report('error', '没有勾选要导入的题目。'); return null }
    if (included.some(item => item.choice === 'create' && (item.existing || item.batchDuplicate) && !item.allowDuplicate)) {
      report('error', '有同名题还没决定：请选择复用、更新答案，或明确勾选保存为异题。'); return null
    }
    const items: ImportItem[] = included.map(item => {
      const result: ImportItem = { id: item.choice === 'create' ? item.newId : item.existing?.id ?? item.newId,
        title: item.title.trim(), answer_markdown: item.answer, source: item.source.trim() || null,
        action: item.choice, expected_version: item.choice === 'create' ? null : item.existing?.version ?? null }
      if (item.choice === 'create' && item.allowDuplicate) result.allow_duplicate = true
      return result
    })
    return { p_space: spaceId, p_uploader: roleId, p_batch_id: batchId.value || crypto.randomUUID(), p_items: items,
      p_learners: learners.value === 'both' ? memberIds.slice() : learners.value === 'self' ? [roleId] : [] }
  }
  // 与现有生命周期一致：角色切换清空预览；关闭保留输入；成功确认后才清空输入。
  function reset() { preview.value = []; originalPaste.value = '' }
  function close() { importOpen.value = false; preview.value = []; previewWarnings.value = [] }
  function confirmed() {
    close(); originalPaste.value = ''; pasteHtml.value = ''; pasteText.value = ''
  }
  return { importOpen, pasteText, originalPaste, preview, previewWarnings, learners,
    accept, parseTyped, mergeSelected, splitItem, toPayload, reset, close, confirmed }
}
