// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const rpcMock = vi.fn()
vi.mock('../src/lib/supabase', () => ({
  rpc: (...args: unknown[]) => rpcMock(...args),
  errorMessage: (cause: unknown) => (cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : String(cause)),
  isUncertain: (cause: unknown) => !!(cause && typeof cause === 'object' && 'uncertain' in cause && cause.uncertain),
  supabase: null,
}))

import QuestionLibrary from '../src/features/questions/QuestionLibrary.vue'

type Member = { id: string; space_id: string; nickname: string; color: string }
const members: Member[] = [
  { id: 'r1', space_id: 's1', nickname: '小玲', color: '#2f6f4f' },
  { id: 'r2', space_id: 's1', nickname: '小陈', color: '#8a5a34' },
  { id: 'r3', space_id: 's1', nickname: '小周', color: '#4a6fa5' },
]
const state = (role_id: string, stage: number, reinforcement = false) =>
  ({ role_id, stage, reinforcement, due_date: '2026-12-05', version: 1 })
const library = [
  { id: 'q1', space_id: 's1', title: '什么是事务？', answer_markdown: '一组操作。', source: '语雀', version: 1,
    uploaded_by: ['r1'], tags: ['数据库'], learning_states: [state('r1', 2)] },
  { id: 'q2', space_id: 's1', title: '聚簇索引和二级索引的区别', answer_markdown: '叶子节点不同。', source: '语雀', version: 3,
    uploaded_by: ['r1', 'r2'], tags: ['数据库', '索引'], learning_states: [state('r2', 4, true)] },
  { id: 'q3', space_id: 's1', title: '还没补答案的题', answer_markdown: '', source: null, version: 1,
    uploaded_by: ['r3'], tags: ['待补'], learning_states: [] },
]

const calls: { name: string; args: Record<string, unknown> }[] = []
let handler: (name: string, args: Record<string, unknown>) => unknown = () => []
const wrappers: ReturnType<typeof mount>[] = []

function defaultHandler(name: string) {
  if (name === 'space_library') return library
  if (name === 'space_tags') return ['数据库', '索引']
  if (name === 'space_mark_learned') return { count: 1 }
  return {}
}

beforeEach(() => {
  calls.length = 0
  handler = defaultHandler
  rpcMock.mockReset()
  rpcMock.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args })
    const result = handler(name, args)
    if (result instanceof Error) throw result
    if (result && typeof result === 'object' && 'reject' in result) throw (result as { reject: unknown }).reject
    return result
  })
})
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()) })

async function mountLibrary() {
  const wrapper = mount(QuestionLibrary, { props: { spaceId: 's1', role: members[0], members } })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

function button(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll('button').find(item => item.text().includes(label))
}

async function openImport(wrapper: ReturnType<typeof mount>) {
  await button(wrapper, '粘贴语雀题目')?.trigger('click')
  await flushPromises()
  return wrapper.find('section.import')
}

describe('题库：成员、标签与档位摘要', () => {
  it('持续显示当前上传角色，列出全部上传人、标签和本角色档位', async () => {
    const wrapper = await mountLibrary()
    expect(wrapper.find('.role-line').text()).toContain('小玲')
    const rows = wrapper.findAll('.library-row')
    expect(rows).toHaveLength(3)
    expect(rows[0].text()).toContain('小玲 上传')
    expect(rows[1].text()).toContain('小玲、小陈 上传')
    expect(rows[2].text()).toContain('小周 上传')
    expect(rows[0].text()).toContain('数据库')
    expect(rows[0].text()).toContain('第 2 档')
    expect(rows[1].text()).toContain('小陈 在学习')
    expect(rows[2].text()).toContain('未加入学习')
    expect(rows[2].text()).toContain('答案为空')
    expect(wrapper.text()).not.toMatch(/宣传|即将上线|敬请期待|开发中|占位/)
  })

  it('上传人筛选包含空间里的第三位成员，不只两人', async () => {
    const wrapper = await mountLibrary()
    const options = wrapper.findAll('.source-label option').map(option => (option.element as HTMLOptionElement).value)
    expect(options).toEqual(['', 'r1', 'r2', 'r3'])
    await wrapper.find('.source-label select').setValue('r3')
    expect(wrapper.findAll('.library-row')).toHaveLength(1)
    await wrapper.find('.source-label select').setValue('')
    await wrapper.find('.search-label input').setValue('聚簇')
    expect(wrapper.findAll('.library-row')).toHaveLength(1)
    expect(wrapper.find('.role-line').text()).toContain('小玲')
  })

  it('标签筛选可用：下拉和题目上的标签都能筛选', async () => {
    const wrapper = await mountLibrary()
    await wrapper.find('.tag-label select').setValue('索引')
    let rows = wrapper.findAll('.library-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('聚簇索引')
    await wrapper.find('.tag-label select').setValue('')
    const chip = wrapper.findAll('.library-row')[0]!.findAll('button.tag').find(item => item.text() === '数据库')
    await chip?.trigger('click')
    rows = wrapper.findAll('.library-row')
    expect(rows).toHaveLength(2)
    expect((wrapper.find('.tag-label select').element as HTMLSelectElement).value).toBe('数据库')
  })
})

describe('题库：加入学习（复用 space_mark_learned）', () => {
  it('答案为空也能勾选并加入当前角色的学习清单', async () => {
    const wrapper = await mountLibrary()
    const boxes = wrapper.findAll('.library-row input[type="checkbox"]')
    expect(boxes[2]!.attributes('disabled')).toBeUndefined()
    await boxes[2]!.setValue(true)
    await flushPromises()
    expect(wrapper.find('.selection-bar').text()).toContain('答案为空')
    await wrapper.find('.selection-bar .primary').trigger('click')
    await flushPromises()
    const mark = calls.find(call => call.name === 'space_mark_learned')
    expect(mark?.args.p_space).toBe('s1')
    expect(mark?.args.p_role).toBe('r1')
    expect(mark?.args.p_question_ids).toEqual(['q3'])
    expect(typeof mark?.args.p_request_id).toBe('string')
    expect(wrapper.find('.notice').text()).toContain('重复加入不会重置')
  })

  it('可为空间里所有成员加入学习，每位成员一次请求', async () => {
    const wrapper = await mountLibrary()
    await wrapper.findAll('.library-row input[type="checkbox"]')[0]!.setValue(true)
    await flushPromises()
    await wrapper.find('.selection-bar select').setValue('all')
    await wrapper.find('.selection-bar .primary').trigger('click')
    await flushPromises()
    const marks = calls.filter(call => call.name === 'space_mark_learned')
    expect(marks.map(call => call.args.p_role)).toEqual(['r1', 'r2', 'r3'])
    expect(marks[0]!.args.p_request_id).not.toBe(marks[1]!.args.p_request_id)
  })
})

describe('题库：标签编辑与保存', () => {
  it('新增题保存时提交完整标签列表', async () => {
    const wrapper = await mountLibrary()
    await wrapper.find('.section-heading .primary').trigger('click')
    const form = wrapper.find('form.editor')
    const inputs = form.findAll('input')
    await inputs[0]!.setValue('新题：事务隔离级别')
    await form.find('textarea').setValue('读已提交等。')
    await inputs[1]!.setValue('语雀')
    await inputs[2]!.setValue('数据库 事务')
    handler = (name, args) => (name === 'space_save_question'
      ? { ...library[0], id: String(args.p_id), title: String(args.p_title), answer_markdown: String(args.p_answer),
        tags: args.p_tags as string[], learning_states: [] }
      : defaultHandler(name))
    await form.trigger('submit')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_question')
    expect(save?.args.p_tags).toEqual(['数据库', '事务'])
    expect(save?.args.p_uploader).toBe('r1')
    expect(save?.args.p_expected_version).toBeNull()
    expect(wrapper.find('form.editor').exists()).toBe(false)
  })

  it('编辑他人的题不发送学习关系，上传人保持原样', async () => {
    const wrapper = await mountLibrary()
    const otherRow = wrapper.findAll('.library-row')[2]!
    await otherRow.findAll('button').find(item => item.text() === '编辑')?.trigger('click')
    const form = wrapper.find('form.editor')
    expect((form.findAll('input')[2]!.element as HTMLInputElement).value).toBe('待补')
    await form.findAll('input')[0]!.setValue('还没补答案的题（改错字）')
    handler = (name, args) => (name === 'space_save_question'
      ? { ...library[2], id: String(args.p_id), title: String(args.p_title), answer_markdown: String(args.p_answer),
        tags: args.p_tags as string[], learning_states: [] }
      : defaultHandler(name))
    await form.trigger('submit')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_question')
    expect(save?.args.p_uploader).toBe('r1')
    expect(save?.args.p_tags).toEqual(['待补'])
    expect(Object.keys(save?.args ?? {})).not.toContain('p_learners')
    expect(wrapper.findAll('.library-row')[2]!.text()).toContain('小周 上传')
  })
})

describe('题库：连续粘贴导入', () => {
  it('第二贴追加到同一预览，保留前一次手改的题名和标签', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    const area = wrapper.find('.import textarea')
    await area.setValue('第1题 手改前的题名\n答案一')
    await button(wrapper, '解析预览')?.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.preview-item')).toHaveLength(1)
    const first = wrapper.findAll('.preview-item')[0]!
    await first.findAll('input')[2]!.setValue('手改后的题名')
    await first.findAll('input')[4]!.setValue('数据库 手改')
    await area.setValue('第2题 什么是索引？\n答案二')
    await button(wrapper, '解析预览')?.trigger('click')
    await flushPromises()
    const items = wrapper.findAll('.preview-item')
    expect(items).toHaveLength(2)
    expect((items[0]!.findAll('input')[2]!.element as HTMLInputElement).value).toBe('手改后的题名')
    expect((items[0]!.findAll('input')[4]!.element as HTMLInputElement).value).toBe('数据库 手改')
    handler = name => (name === 'space_confirm_import' ? { count: 2, learned_count: 2 } : defaultHandler(name))
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    const confirm = calls.find(call => call.name === 'space_confirm_import')
    const sent = confirm?.args.p_items as { title: string; tags?: string[]; action: string }[]
    expect(sent).toHaveLength(2)
    expect(sent[0]).toMatchObject({ title: '手改后的题名', tags: ['数据库', '手改'] })
    expect(sent[1]!.title).toBe('什么是索引？')
    expect(confirm?.args.p_uploader).toBe('r1')
    expect(confirm?.args.p_learners).toEqual(['r1'])
    expect(wrapper.findAll('.preview-item')).toHaveLength(0)
  })

  it('导入网络不确定时保留预览，重试仍用同一批次和同一内容', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    await wrapper.find('.import textarea').setValue('第1题 唯一题甲\n答案甲')
    await button(wrapper, '解析预览')?.trigger('click')
    await flushPromises()
    handler = name => (name === 'space_confirm_import' ? { reject: Object.assign(new Error('网关超时'), { uncertain: true }) } : defaultHandler(name))
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.preview-item')).toHaveLength(1)
    const first = calls.find(call => call.name === 'space_confirm_import')
    await wrapper.findAll('.preview-item input')[2]!.setValue('改过的标题')
    handler = name => (name === 'space_confirm_import' ? { count: 1, learned_count: 1 } : defaultHandler(name))
    await button(wrapper, '用原请求重试导入')?.trigger('click')
    await flushPromises()
    const sends = calls.filter(call => call.name === 'space_confirm_import')
    expect(sends).toHaveLength(2)
    expect(sends[1]!.args).toEqual(sends[0]!.args)
    expect(sends[1]!.args.p_batch_id).toBe(first?.args.p_batch_id)
  })

  it('待确认片段要填好题名才能确认导入', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    await wrapper.find('.import textarea').setValue('什么是事务？\n一组操作的集合。')
    await button(wrapper, '解析预览')?.trigger('click')
    await flushPromises()
    const items = wrapper.findAll('.preview-item')
    expect(items).toHaveLength(1)
    expect(items[0]!.text()).toContain('待确认片段')
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    expect(wrapper.find('.error').text()).toContain('还没有题名')
    expect(calls.some(call => call.name === 'space_confirm_import')).toBe(false)
    await wrapper.findAll('.preview-item input')[2]!.setValue('什么是原子性？')
    handler = name => (name === 'space_confirm_import' ? { count: 1, learned_count: 1 } : defaultHandler(name))
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    const confirm = calls.find(call => call.name === 'space_confirm_import')
    expect((confirm?.args.p_items as { title: string }[])[0]!.title).toBe('什么是原子性？')
  })

  it('缺答案的题只提示，不阻止导入和默认加入学习', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    await wrapper.find('.import textarea').setValue('第1题 只有题名\n第2题 第二题\n答案在这里\n')
    await button(wrapper, '解析预览')?.trigger('click')
    await flushPromises()
    const items = wrapper.findAll('.preview-item')
    expect(items).toHaveLength(2)
    expect(items[0]!.text()).toContain('答案为空')
    expect(items[0]!.text()).toContain('缺少答案')
    handler = name => (name === 'space_confirm_import' ? { count: 2, learned_count: 2 } : defaultHandler(name))
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    const confirm = calls.find(call => call.name === 'space_confirm_import')
    expect(confirm?.args.p_items).toHaveLength(2)
    expect(confirm?.args.p_learners).toEqual(['r1'])
  })

  it('可选样例入口会用期望题名核对解析结果', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    const sample = wrapper.find('details.sample')
    const areas = sample.findAll('textarea')
    await areas[0]!.setValue('## 什么是事务？\n答案\n## 什么是索引？\n答案')
    await areas[1]!.setValue('什么是事务？\n什么是索引？')
    await sample.findAll('button').find(item => item.text().includes('用样例校验解析'))?.trigger('click')
    await flushPromises()
    expect(sample.text()).toContain('与期望一致')
  })
})

describe('题库：保存与同名题的原请求重试', () => {
  it('新增题用稳定 id 和请求 id 提交', async () => {
    const wrapper = await mountLibrary()
    await wrapper.find('.section-heading .primary').trigger('click')
    const form = wrapper.find('form.editor')
    await form.findAll('input')[0]!.setValue('全新题目：MVCC')
    await form.find('textarea').setValue('多版本并发控制。')
    handler = (name, args) => (name === 'space_save_question'
      ? { ...library[0], id: String(args.p_id), title: String(args.p_title), answer_markdown: String(args.p_answer), tags: [], learning_states: [] }
      : defaultHandler(name))
    await form.trigger('submit')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_question')
    expect(save?.args.p_id).toMatch(/[0-9a-f-]{36}/)
    expect(save?.args.p_request_id).toMatch(/[0-9a-f-]{36}/)
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  it('保存结果不确定时保留编辑器，重试仍发原请求', async () => {
    const wrapper = await mountLibrary()
    await wrapper.find('.section-heading .primary').trigger('click')
    const form = wrapper.find('form.editor')
    await form.findAll('input')[0]!.setValue('网络题目')
    await form.find('textarea').setValue('答案')
    handler = name => (name === 'space_save_question' ? { reject: Object.assign(new Error('网络超时'), { uncertain: true }) } : defaultHandler(name))
    await form.trigger('submit')
    await flushPromises()
    const first = calls.find(call => call.name === 'space_save_question')
    expect(wrapper.find('form.editor').exists()).toBe(true)
    expect(wrapper.find('.error').text()).toContain('网络未能确认')
    // 结果不明时合成锁保持生效，父页面不能切角色丢掉原请求。
    expect(wrapper.emitted('busy')?.at(-1)).toEqual([true])
    await form.findAll('input')[0]!.setValue('改了标题')
    handler = (name, args) => (name === 'space_save_question'
      ? { ...library[0], id: String(args.p_id), title: '网络题目', answer_markdown: '答案', tags: [], learning_states: [] }
      : defaultHandler(name))
    await button(wrapper, '用原请求重试')?.trigger('click')
    await flushPromises()
    const saves = calls.filter(call => call.name === 'space_save_question')
    expect(saves).toHaveLength(2)
    expect(saves[1]!.args).toEqual(saves[0]!.args)
    expect(first?.args.p_id).toBe(saves[1]!.args.p_id)
  })

  it('题库同名题默认复用并提交已有 id 与版本，不静默覆盖', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    await wrapper.find('.import textarea').setValue('第1题 什么是事务？\n新的答案内容')
    await button(wrapper, '解析预览')?.trigger('click')
    await flushPromises()
    const item = wrapper.findAll('.preview-item')[0]!
    expect(item.text()).toContain('题库同名题')
    expect(item.text()).toContain('复用已有题')
    handler = name => (name === 'space_confirm_import' ? { count: 1, learned_count: 1 } : defaultHandler(name))
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    const confirm = calls.find(call => call.name === 'space_confirm_import')
    const sent = (confirm?.args.p_items as { id: string; action: string; expected_version: number | null }[])[0]!
    expect(sent).toMatchObject({ id: 'q1', action: 'reuse', expected_version: 1 })
  })
})

describe('题库：预览标签可以删改或留空', () => {
  it('点掉已应用的标签，标签输入框清空，已有标签仍可作为建议', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    await wrapper.find('.import textarea').setValue('第1题 带标签的题 #数据库\n答案')
    await button(wrapper, '解析预览')?.trigger('click')
    await flushPromises()
    const preview = () => wrapper.findAll('.preview-item')[0]!
    expect(preview().findAll('button.tag').map(item => item.text()).join()).toContain('数据库')
    const chip = preview().findAll('button.tag').find(item => item.text().includes('数据库'))
    await chip?.trigger('click')
    await flushPromises()
    expect((preview().findAll('input')[4]!.element as HTMLInputElement).value).toBe('')
    expect(preview().text()).toContain('已有标签建议')
  })
})