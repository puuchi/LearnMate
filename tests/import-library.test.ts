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
]
const library = [
  { id: 'q1', space_id: 's1', title: '什么是事务？', answer_markdown: '一组操作。', source: '语雀', version: 1, uploaded_by: ['r1'] },
  { id: 'q2', space_id: 's1', title: '聚簇索引和二级索引的区别', answer_markdown: '叶子节点不同。', source: '语雀', version: 3, uploaded_by: ['r1', 'r2'] },
  { id: 'q3', space_id: 's1', title: '还没补答案的题', answer_markdown: '', source: null, version: 1, uploaded_by: ['r2'] },
]

const calls: { name: string; args: Record<string, unknown> }[] = []
let handler: (name: string, args: Record<string, unknown>) => unknown = name => (name === 'space_library' ? library : {})
const wrappers: ReturnType<typeof mount>[] = []

beforeEach(() => {
  calls.length = 0
  handler = name => (name === 'space_library' ? library : {})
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

describe('题库：来源、上传角色、搜索与标记', () => {
  it('持续显示当前上传角色并列出上传人', async () => {
    const wrapper = await mountLibrary()
    expect(wrapper.find('.role-line').text()).toContain('小玲')
    const rows = wrapper.findAll('.library-row')
    expect(rows).toHaveLength(3)
    expect(rows[0].text()).toContain('小玲 上传')
    expect(rows[1].text()).toContain('小玲、小陈 上传')
    expect(wrapper.text()).not.toMatch(/宣传|即将上线|敬请期待|开发中|占位/)
  })

  it('按来源筛选与搜索只影响列表，不改变答辩角色', async () => {
    const wrapper = await mountLibrary()
    await wrapper.find('.source-label select').setValue('r2')
    expect(wrapper.findAll('.library-row')).toHaveLength(2)
    await wrapper.find('.search-label input').setValue('聚簇')
    expect(wrapper.findAll('.library-row')).toHaveLength(1)
    expect(wrapper.find('.role-line').text()).toContain('小玲')
  })

  it('默认只标记当前角色，跳过没有答案的题', async () => {
    const wrapper = await mountLibrary()
    const boxes = wrapper.findAll('.library-row input[type="checkbox"]')
    expect(boxes[2].attributes('disabled')).toBeDefined()
    await boxes[0].setValue(true)
    await flushPromises()
    await wrapper.find('.selection-bar .primary').trigger('click')
    await flushPromises()
    const mark = calls.find(call => call.name === 'space_mark_learned')
    expect(mark?.args.p_space).toBe('s1')
    expect(mark?.args.p_role).toBe('r1')
    expect(mark?.args.p_question_ids).toEqual(['q1'])
    expect(typeof mark?.args.p_request_id).toBe('string')
  })

  it('两人都学了会为两个角色各发一次标记', async () => {
    const wrapper = await mountLibrary()
    await wrapper.findAll('.library-row input[type="checkbox"]')[0].setValue(true)
    await flushPromises()
    await wrapper.find('.selection-bar select').setValue('both')
    await wrapper.find('.selection-bar .primary').trigger('click')
    await flushPromises()
    const marks = calls.filter(call => call.name === 'space_mark_learned')
    expect(marks.map(call => call.args.p_role)).toEqual(['r1', 'r2'])
    expect(marks[0].args.p_request_id).not.toBe(marks[1].args.p_request_id)
  })
})

describe('题库：新增与编辑的原请求重试', () => {
  it('新增题用稳定 id 和 request，保存确认后才关闭编辑器', async () => {
    const wrapper = await mountLibrary()
    await wrapper.find('.section-heading .primary').trigger('click')
    const form = wrapper.find('form.editor')
    await form.findAll('input')[0].setValue('新题：事务隔离级别')
    await form.find('textarea').setValue('读已提交等。')
    await form.findAll('input')[1].setValue('语雀')
    handler = (name, args) => (name === 'space_save_question'
      ? { ...library[0], id: String(args.p_id), title: String(args.p_title), answer_markdown: String(args.p_answer), version: 1 }
      : library)
    await form.trigger('submit')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_question')
    expect(save?.args.p_space).toBe('s1')
    expect(save?.args.p_uploader).toBe('r1')
    expect(save?.args.p_expected_version).toBeNull()
    expect(save?.args.p_title).toBe('新题：事务隔离级别')
    expect(save?.args.p_id).toMatch(/[0-9a-f-]{36}/)
    expect(save?.args.p_request_id).toMatch(/[0-9a-f-]{36}/)
    expect(wrapper.find('form.editor').exists()).toBe(false)
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  it('网络不确定时保留编辑器，重试原样重发（内容不变）', async () => {
    const wrapper = await mountLibrary()
    await wrapper.find('.section-heading .primary').trigger('click')
    const form = wrapper.find('form.editor')
    await form.findAll('input')[0].setValue('网络题目')
    await form.find('textarea').setValue('答案')
    handler = name => (name === 'space_save_question' ? { reject: Object.assign(new Error('网络超时'), { uncertain: true }) } : library)
    await form.trigger('submit')
    await flushPromises()
    const first = calls.find(call => call.name === 'space_save_question')
    expect(wrapper.find('form.editor').exists()).toBe(true)
    expect(wrapper.find('.error').text()).toContain('网络未能确认')
    // 结果不明时合成锁保持生效，父页面不能切角色丢掉原请求
    expect(wrapper.emitted('busy')?.at(-1)).toEqual([true])
    // 用户在编辑器里改了内容，重试仍然是原请求内容
    await form.findAll('input')[0].setValue('改了标题')
    handler = name => (name === 'space_save_question' ? { ...library[0], id: first?.args.p_id as string, title: '网络题目', answer_markdown: '答案', version: 1 } : library)
    const retry = wrapper.findAll('button').find(button => button.text().includes('用原请求重试'))
    await retry?.trigger('click')
    await flushPromises()
    const saves = calls.filter(call => call.name === 'space_save_question')
    expect(saves).toHaveLength(2)
    expect(saves[1].args).toEqual(saves[0].args)
  })
})

describe('题库：粘贴导入预览与确认', () => {
  const paste = '第12题 什么是事务？\n1. 原子性\n2. 一致性\n第13题 什么是索引？\n1. 加速查询\n'

  async function openImport(wrapper: ReturnType<typeof mount>) {
    await wrapper.findAll('button').find(button => button.text().includes('粘贴语雀题目'))?.trigger('click')
    const area = wrapper.find('.import textarea')
    await area.setValue(paste)
    await wrapper.findAll('button').find(button => button.text().includes('解析预览'))?.trigger('click')
    await flushPromises()
  }

  it('预览显示两题，同名题要求明确处理且不静默覆盖', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    const items = wrapper.findAll('.preview-item')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('什么是事务？')
    expect(items[0].text()).toContain('题库同名题')
    expect((items[1].findAll('input')[2].element as HTMLInputElement).value).toBe('什么是索引？')
    expect((wrapper.find('.confirm-bar select').element as HTMLSelectElement).value).toBe('self')
  })

  it('未决定同名题时拒绝确认', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    const radio = wrapper.findAll('.preview-item input[type="radio"]').find(input => (input.element as HTMLInputElement).value === 'create')
    await radio?.setValue(true)
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    expect(wrapper.find('.error').text()).toContain('有同名题还没决定')
    expect(calls.some(call => call.name === 'space_confirm_import')).toBe(false)
  })

  it('复用已有题时提交固定批次与稳定题目 id，成功后才清空预览', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    handler = name => (name === 'space_confirm_import' ? { count: 2, learned_count: 2 } : library)
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    const confirm = calls.find(call => call.name === 'space_confirm_import')
    const items = confirm?.args.p_items as { id: string; action: string; expected_version: number | null }[]
    expect(confirm?.args.p_uploader).toBe('r1')
    expect(confirm?.args.p_batch_id).toMatch(/[0-9a-f-]{36}/)
    expect(confirm?.args.p_learners).toEqual(['r1'])
    expect(items[0]).toMatchObject({ id: 'q1', action: 'reuse', expected_version: 1 })
    expect(items[1].action).toBe('create')
    expect(wrapper.findAll('.preview-item')).toHaveLength(0)
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  it('导入网络不确定时保留预览，重试仍用同一批次和同一内容', async () => {
    const wrapper = await mountLibrary()
    await openImport(wrapper)
    handler = name => (name === 'space_confirm_import' ? { reject: Object.assign(new Error('网关超时'), { uncertain: true }) } : library)
    await wrapper.find('.confirm-bar .primary').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.preview-item')).toHaveLength(2)
    const first = calls.find(call => call.name === 'space_confirm_import')
    // 预览里改标题后重试，仍然发送冻结的原内容
    await wrapper.findAll('.preview-item input')[0].setValue('改过的标题')
    handler = name => (name === 'space_confirm_import' ? { count: 2, learned_count: 1 } : library)
    await wrapper.findAll('button').find(button => button.text().includes('用原请求重试导入'))?.trigger('click')
    await flushPromises()
    const sends = calls.filter(call => call.name === 'space_confirm_import')
    expect(sends).toHaveLength(2)
    expect(sends[1].args).toEqual(sends[0].args)
    expect(sends[1].args.p_batch_id).toBe(first?.args.p_batch_id)
  })

  it('缺答案的题只入库不首学（不进入标记）', async () => {
    const wrapper = await mountLibrary()
    await wrapper.findAll('button').find(button => button.text().includes('粘贴语雀题目'))?.trigger('click')
    await wrapper.find('.import textarea').setValue('第1题 只有题名\n第2题 第二题\n答案在这里\n')
    await wrapper.findAll('button').find(button => button.text().includes('解析预览'))?.trigger('click')
    await flushPromises()
    const items = wrapper.findAll('.preview-item')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('缺答案')
    expect(items[0].text()).toContain('缺少答案')
  })
})