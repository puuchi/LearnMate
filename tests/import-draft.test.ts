import { describe, expect, it, vi } from 'vitest'
import { useImportDraft } from '../src/features/questions/useImportDraft'
import type { Question } from '../src/lib/types'

const existing: Question = { id: 'existing', space_id: 's', title: '进程是什么？', answer_markdown: '原答案', source: '笔记', version: 3, uploaded_by: ['r2'] }
function setup(questions: Question[] = []) {
  const report = vi.fn(); const draft = useImportDraft(() => questions, report)
  const payload = () => draft.toPayload('s', 'r1', ['r1', 'r2'])
  return { draft, report, payload }
}
describe('独立导入草稿生命周期', () => {
  it('同名题默认复用并保留版本；人工修改不改变批次和题目 ID', () => {
    const { draft, payload } = setup([existing])
    draft.accept({ html: '', text: '# 进程是什么\n新答案\n# 第二题\n答案二' })
    const before = payload()!
    expect(before.p_items[0]).toMatchObject({ id: 'existing', action: 'reuse', expected_version: 3 })
    const id = before.p_items[1]!.id
    draft.preview.value[1]!.answer = '手工修正'
    const after = payload()!
    expect(after.p_batch_id).toBe(before.p_batch_id)
    expect(after.p_items[1]).toMatchObject({ id, answer_markdown: '手工修正' })
    expect(draft.originalPaste.value).not.toContain('手工修正')
  })
  it('批次同名异题必须明确确认，排除条目不进入 payload', () => {
    const { draft, payload, report } = setup()
    draft.accept({ html: '', text: '# 同名\n答案一\n# 同名\n答案二' })
    expect(payload()).toBeNull(); expect(report).toHaveBeenLastCalledWith('error', expect.stringContaining('同名题'))
    draft.preview.value[1]!.allowDuplicate = true
    expect(payload()!.p_items[1]!.allow_duplicate).toBe(true)
    draft.preview.value[1]!.include = false
    expect(payload()!.p_items).toHaveLength(1)
  })
  it('合并只接受相邻两题以上，保留首题名并拼答案', () => {
    const { draft, report } = setup()
    draft.accept({ html: '', text: '# 甲\n答甲\n# 乙\n答乙\n# 丙\n答丙' })
    draft.preview.value[0]!.mergeSelected = true; draft.preview.value[2]!.mergeSelected = true
    draft.mergeSelected(); expect(draft.preview.value).toHaveLength(3)
    expect(report).toHaveBeenLastCalledWith('error', '只能合并相邻的题。')
    draft.preview.value[2]!.mergeSelected = false; draft.preview.value[1]!.mergeSelected = true
    draft.mergeSelected()
    expect(draft.preview.value).toHaveLength(2)
    expect(draft.preview.value[0]).toMatchObject({ title: '甲', answer: '答甲\n\n答乙' })
  })
  it('拆分保留原题 ID，新题获得新 ID 和独立答案', () => {
    const { draft, payload } = setup()
    draft.accept({ html: '', text: '# 原题\n原答案\n新题\n新答案' })
    const id = payload()!.p_items[0]!.id
    draft.preview.value[0]!.splitAt = '原答案\n'.length
    draft.splitItem(0)
    const items = payload()!.p_items
    expect(items[0]).toMatchObject({ id, title: '原题', answer_markdown: '原答案' })
    expect(items[1]).toMatchObject({ title: '新题', answer_markdown: '新答案' })
    expect(items[1]!.id).not.toBe(id)
  })
  it('首学范围只影响 payload；只有确认成功才清掉原始输入', () => {
    const { draft, payload } = setup()
    draft.importOpen.value = true
    draft.accept({ html: '', text: '# 题目\n答案' })
    expect(payload()!.p_learners).toEqual(['r1'])
    draft.learners.value = 'both'; expect(payload()!.p_learners).toEqual(['r1', 'r2'])
    draft.learners.value = 'store'; expect(payload()!.p_learners).toEqual([])
    draft.close(); expect(draft.pasteText.value).toBe('# 题目\n答案')
    draft.parseTyped(); expect(draft.preview.value).toHaveLength(1)
    draft.confirmed()
    expect(draft.preview.value).toEqual([]); expect(draft.previewWarnings.value).toEqual([])
    expect(draft.originalPaste.value).toBe(''); expect(draft.pasteText.value).toBe('')
    expect(draft.importOpen.value).toBe(false)
  })
})
