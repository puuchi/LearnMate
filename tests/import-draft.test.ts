import { describe, expect, it, vi } from 'vitest'
import { useImportDraft } from '../src/features/questions/useImportDraft'
import type { Question } from '../src/lib/types'

const existing = {
  id: 'existing', space_id: 's', title: '进程是什么？', answer_markdown: '原答案', source: '笔记',
  version: 3, uploaded_by: ['r2'], tags: ['进程'], learning_states: [],
}
function setup(questions: Question[] = [], tags: string[] = []) {
  const report = vi.fn()
  const draft = useImportDraft(() => questions, report, { existingTags: () => tags })
  const payload = () => draft.toPayload('s', 'r1', ['r1', 'r2', 'r3'])
  return { draft, report, payload }
}

describe('连续粘贴：同一批预览', () => {
  it('第二贴追加到同一预览，首条手改标签/答案与条目 ID 都保留', () => {
    const { draft, payload } = setup()
    draft.accept({ html: '', text: '# 第一题\n原答案' })
    const first = payload()!
    const firstId = first.p_items[0]!.id
    const firstBatch = first.p_batch_id
    draft.preview.value[0]!.title = '第一题（手改）'
    draft.preview.value[0]!.answer = '手工修正'
    draft.preview.value[0]!.source = 'Obsidian'
    draft.updateTags(0, '数据库 手改')

    draft.accept({ html: '', text: '# 第二题\n答案二' })

    expect(draft.preview.value).toHaveLength(2)
    expect(draft.preview.value[0]).toMatchObject({
      title: '第一题（手改）', answer: '手工修正', source: 'Obsidian', tags: ['数据库', '手改'],
    })
    const after = payload()!
    expect(after.p_items).toHaveLength(2)
    expect(after.p_items[0]).toMatchObject({
      id: firstId, title: '第一题（手改）', answer_markdown: '手工修正', source: 'Obsidian', tags: ['数据库', '手改'],
    })
    expect(after.p_items[1]!.title).toBe('第二题')
    // 内容变了允许新批次，重试仍靠固定条目 ID 去重。
    expect(after.p_batch_id).not.toBe(firstBatch)
    expect(draft.originalPaste.value).toContain('第一题')
    expect(draft.originalPaste.value).not.toContain('手工修正')
  })

  it('预览内容不变时批次和条目 ID 稳定，可直接重试', () => {
    const { draft, payload } = setup()
    draft.accept({ html: '', text: '# 甲\n答案甲' })
    const first = payload()!
    const second = payload()!
    expect(second.p_batch_id).toBe(first.p_batch_id)
    expect(second.p_items).toEqual(first.p_items)
    draft.preview.value[0]!.answer = '改过的答案'
    expect(payload()!.p_batch_id).toBe(first.p_batch_id)
  })

  it('写入结果未确认时冻结：不能追加，也不能换批次', () => {
    const { draft, report, payload } = setup()
    draft.accept({ html: '', text: '# 甲\n答案甲' })
    const before = payload()!
    draft.setFrozen(true)
    draft.pasteText.value = '# 乙\n答案乙'
    expect(draft.accept({ html: '', text: '# 丙\n答案丙' })).toBe(false)
    expect(draft.parseTyped()).toBe(false)
    expect(draft.preview.value).toHaveLength(1)
    expect(report).toHaveBeenCalledWith('error', expect.stringContaining('还没确认'))
    draft.setFrozen(false)
    expect(payload()!.p_batch_id).toBe(before.p_batch_id)
  })

  it('同批重复标题在追加后也能检测到，必须明确确认异题', () => {
    const { draft, payload, report } = setup()
    draft.accept({ html: '', text: '# 同名\n答案一' })
    draft.accept({ html: '', text: '# 同名\n答案二' })
    expect(draft.preview.value[1]!.batchDuplicate).toBe(true)
    expect(payload()).toBeNull()
    expect(report).toHaveBeenLastCalledWith('error', expect.stringContaining('同名题'))
    draft.preview.value[1]!.allowDuplicate = true
    expect(payload()!.p_items[1]!.allow_duplicate).toBe(true)
    draft.preview.value[1]!.include = false
    expect(payload()!.p_items).toHaveLength(1)
  })
})

describe('解析预览：不覆盖既有条目', () => {
  it('剪贴板 HTML 只消费一次，之后用纯文本解析，不覆盖手改内容', () => {
    const { draft } = setup()
    draft.accept({ html: '<h2>HTML 旧题</h2><p>旧答案</p>', text: 'HTML 旧题\n旧答案' })
    expect(draft.preview.value).toHaveLength(1)
    draft.preview.value[0]!.answer = '手改答案'
    draft.pasteText.value = '## 纯文本新题\n新答案'
    expect(draft.parseTyped()).toBe(true)
    expect(draft.preview.value).toHaveLength(2)
    expect(draft.preview.value[0]).toMatchObject({ title: 'HTML 旧题', answer: '手改答案' })
    expect(draft.preview.value[1]).toMatchObject({ title: '纯文本新题', answer: '新答案' })
  })

  it('同一段文字重复解析只提示，不重复追加', () => {
    const { draft, report } = setup()
    draft.accept({ html: '', text: '# 甲\n答案' })
    expect(draft.parseTyped()).toBe(false)
    expect(draft.preview.value).toHaveLength(1)
    expect(report).toHaveBeenLastCalledWith('notice', expect.stringContaining('已经在预览里'))
  })

  it('在输入框续写时只解析新增的一段', () => {
    const { draft } = setup()
    draft.accept({ html: '', text: '## 甲\n答甲' })
    draft.pasteText.value = '## 甲\n答甲\n## 乙\n答乙'
    expect(draft.parseTyped()).toBe(true)
    expect(draft.preview.value.map(item => item.title)).toEqual(['甲', '乙'])
    expect(draft.preview.value[0]!.answer).toBe('答甲')
  })
})

describe('待确认片段与空答案', () => {
  it('没有可靠边界时保留待确认片段，填好题名才能导入', () => {
    const { draft, payload, report } = setup()
    draft.accept({ html: '', text: '什么是事务？\n一组操作的集合。' })
    expect(draft.preview.value[0]).toMatchObject({ title: '', pendingTitle: true })
    expect(draft.preview.value[0]!.answer).toContain('什么是事务？')
    expect(payload()).toBeNull()
    expect(report).toHaveBeenLastCalledWith('error', expect.stringContaining('还没有题名'))
    draft.preview.value[0]!.title = '什么是事务？'
    draft.recheck()
    expect(draft.preview.value[0]!.pendingTitle).toBe(false)
    expect(payload()!.p_items[0]).toMatchObject({ title: '什么是事务？', action: 'create' })
  })

  it('空答案只提示，不阻止导入和加入学习', () => {
    const { draft, payload } = setup()
    draft.accept({ html: '', text: '# 只有题名' })
    expect(draft.preview.value[0]!.warnings.join()).toContain('缺少答案')
    const items = payload()!.p_items
    expect(items).toHaveLength(1)
    expect(items[0]!.answer_markdown).toBe('')
    expect(payload()!.p_learners).toEqual(['r1'])
  })
})

describe('标签', () => {
  it('优先建议已有标签，可追加、删改或留空', () => {
    const { draft, payload } = setup([], ['数据库', '索引'])
    draft.accept({ html: '', text: '# 事务 #数据库\n答案' })
    const item = draft.preview.value[0]!
    expect(item.tags).toEqual(['数据库'])
    expect(item.tagSuggestions).toContain('索引')
    expect(item.tagSuggestions).not.toContain('数据库')
    draft.addTag(0, '索引')
    expect(payload()!.p_items[0]!.tags).toEqual(['数据库', '索引'])
    draft.updateTags(0, '')
    expect(draft.preview.value[0]!.tags).toEqual([])
    expect(payload()!.p_items[0]!.tags).toEqual([])
    expect(draft.preview.value[0]!.tagSuggestions).toContain('数据库')
  })

  it('复用已有题时不改它的标签，新建或更新时提交完整标签列表', () => {
    const { draft, payload } = setup([existing])
    draft.accept({ html: '', text: '# 进程是什么？\n新答案' })
    expect(draft.preview.value[0]!.choice).toBe('reuse')
    const reused = payload()!.p_items[0]!
    expect(reused).toMatchObject({ id: 'existing', action: 'reuse', expected_version: 3 })
    expect(reused.tags).toBeUndefined()
    draft.preview.value[0]!.choice = 'update'
    draft.updateTags(0, '进程 调度')
    expect(payload()!.p_items[0]).toMatchObject({ id: 'existing', action: 'update', tags: ['进程', '调度'] })
  })
})

describe('合并与拆分保留标签和标识', () => {
  it('合并只接受相邻两题以上，保留首题标签并拼答案', () => {
    const { draft, report } = setup()
    draft.accept({ html: '', text: '# 甲 #一\n答甲\n# 乙 #二\n答乙\n# 丙\n答丙' })
    draft.preview.value[0]!.mergeSelected = true
    draft.preview.value[2]!.mergeSelected = true
    draft.mergeSelected()
    expect(draft.preview.value).toHaveLength(3)
    expect(report).toHaveBeenLastCalledWith('error', '只能合并相邻的题。')
    draft.preview.value[2]!.mergeSelected = false
    draft.preview.value[1]!.mergeSelected = true
    draft.mergeSelected()
    expect(draft.preview.value).toHaveLength(2)
    expect(draft.preview.value[0]).toMatchObject({ title: '甲', answer: '答甲\n\n答乙', tags: ['一', '二'] })
  })

  it('拆分保留原题 ID 和标签，新题获得新 ID', () => {
    const { draft, payload } = setup()
    draft.accept({ html: '', text: '# 原题 #数据库\n原答案\n新题\n新答案' })
    const id = payload()!.p_items[0]!.id
    draft.preview.value[0]!.splitAt = '原答案\n'.length
    draft.splitItem(0)
    const items = payload()!.p_items
    expect(items[0]).toMatchObject({ id, title: '原题', answer_markdown: '原答案', tags: ['数据库'] })
    expect(items[1]).toMatchObject({ title: '新题', answer_markdown: '新答案', tags: ['数据库'] })
    expect(items[1]!.id).not.toBe(id)
  })
})

describe('首学范围与生命周期', () => {
  it('默认只学习自己，可为空间里所有成员追加学习（不写死两人）', () => {
    const { draft, payload } = setup()
    draft.accept({ html: '', text: '# 题目\n答案' })
    expect(payload()!.p_learners).toEqual(['r1'])
    draft.learners.value = 'all'
    expect(payload()!.p_learners).toEqual(['r1', 'r2', 'r3'])
  })

  it('关闭保留输入，确认成功后才清空输入和预览', () => {
    const { draft } = setup()
    draft.importOpen.value = true
    draft.accept({ html: '', text: '# 题目\n答案' })
    draft.close()
    expect(draft.pasteText.value).toBe('# 题目\n答案')
    draft.parseTyped()
    expect(draft.preview.value).toHaveLength(1)
    draft.confirmed()
    expect(draft.preview.value).toEqual([])
    expect(draft.previewWarnings.value).toEqual([])
    expect(draft.originalPaste.value).toBe('')
    expect(draft.pasteText.value).toBe('')
    expect(draft.importOpen.value).toBe(false)
  })
})

it('追加和题库刷新不能静默更换既有更新目标或预览版本', () => {
  const original = { ...existing, tags: ['进程'] }
  const other = { ...existing, id: 'other', title: '线程是什么？', version: 7 }
  const { draft, payload } = setup([original, other])
  draft.accept({ html: '', text: '# 进程是什么？\n初始答案' })
  draft.preview.value[0]!.choice = 'update'
  draft.preview.value[0]!.title = '线程是什么？'
  draft.preview.value[0]!.answer = '人工答案'
  original.version = 4
  draft.accept({ html: '', text: '# 另一个新题\n新答案' })
  draft.recheck()
  const update = payload()!.p_items[0]!
  expect(update).toMatchObject({ id: 'existing', expected_version: 3, action: 'update', title: '线程是什么？', answer_markdown: '人工答案' })
})