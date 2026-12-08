// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import QuestionLibrary from '../src/features/questions/QuestionLibrary.vue'
import { memberA, memberB, space } from './helpers'

const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ rpc: api.rpc, errorMessage: (e: unknown) => String(e), isUncertain: () => false }))
const q = { id: 'q1', space_id: space.id, title: '共享题', answer_markdown: '答案', source: null, version: 2, uploaded_by: [memberB.id], tags: ['网络'], learning_states: [] }
const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => { wrappers.splice(0).forEach(w => w.unmount()); api.rpc.mockReset() })
function setup() {
  api.rpc.mockImplementation(async (name: string) => {
    if (name === 'space_library') return [q]
    if (name === 'space_question_order') return { ids: [], version: 0 }
    return {}
  })
  const w = mount(QuestionLibrary, { props: { space, role: memberA, active: true } }); wrappers.push(w); return w
}
function button(w: ReturnType<typeof mount>, name: string) { return w.findAll('button').find(x => x.text() === name)! }
it('试答先遮住答案，可查看和结束，不提交评价', async () => {
  const w = setup(); await flushPromises()
  await button(w, '全部').trigger('click')
  await button(w, '共享题').trigger('click')
  expect(w.get('.library-answer').text()).toContain('答案')
  await button(w, '试答').trigger('click')
  expect(w.find('.library-answer').exists()).toBe(false)
  expect(w.findAll('button').some(b => ['已掌握', '未掌握'].includes(b.text()))).toBe(false)
  await button(w, '查看答案').trigger('click')
  expect(w.get('.library-answer').text()).toContain('答案')
  await button(w, '结束试答').trigger('click')
  expect(w.get('.library-answer').text()).toContain('答案')
  expect(api.rpc.mock.calls.some(call => call[0] === 'space_submit' || call[0] === 'space_mark_learned')).toBe(false)
  await button(w, '试答').trigger('click')
  expect(w.find('.library-answer').exists()).toBe(false)
})
it('新增题提交当前成员并保留可空答案', async () => {
  const w = setup(); await flushPromises(); await button(w, '添加题目 ⌄').trigger('click'); await button(w, '手动添加').trigger('click')
  await w.get('input[placeholder="写下问题"]').setValue('新题')
  await w.get('form').trigger('submit'); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_save_question', expect.objectContaining({ p_title: '新题', p_answer: '', p_uploader: memberA.id, p_expected_version: null }))
})

it('默认关闭详情；筛选后打开和关闭保持搜索与状态', async () => {
  const w = setup(); await flushPromises()
  expect(button(w, '在学').attributes('aria-pressed')).toBe('true')
  expect(w.find('.library-main').exists()).toBe(false)
  await w.get('[aria-label="搜索题目或标签"]').setValue('共享')
  await button(w, '未加入').trigger('click')
  await button(w, '共享题').trigger('click')
  expect(w.get('.library-answer').text()).toContain('答案')
  await w.get('[aria-label="关闭详情"]').trigger('click')
  expect(w.find('.library-main').exists()).toBe(false)
  expect((w.get('[aria-label="搜索题目或标签"]').element as HTMLInputElement).value).toBe('共享')
  expect(button(w, '未加入').attributes('aria-pressed')).toBe('true')
})
it('多选加入使用当前成员和选择的题', async () => {
  const w = setup(); await flushPromises()
  await button(w, '全部').trigger('click')
  await button(w, '多选').trigger('click')
  await w.get('[aria-label="选择 共享题"]').setValue(true)
  await button(w, '加入学习').trigger('click'); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_mark_learned', expect.objectContaining({ p_role: memberA.id, p_question_ids: ['q1'] }))
})

it('点击题目整行打开，再点同一行关闭，多选不触发详情', async () => {
  const w = setup(); await flushPromises()
  await button(w, '全部').trigger('click')
  await w.get('.library-table tbody tr').trigger('click')
  expect(w.get('.library-answer').text()).toContain('答案')
  await w.get('.library-table tbody tr').trigger('click')
  expect(w.find('.library-main').exists()).toBe(false)
  await button(w, '多选').trigger('click')
  await w.get('[aria-label="选择 共享题"]').setValue(true)
  expect(w.find('.library-main').exists()).toBe(false)
})

it('切换学习状态时多选入口保留布局位置', async () => {
  const w = setup(); await flushPromises()
  await button(w, '全部').trigger('click')
  const control = w.get('.bulk-toggle')
  expect(control.classes()).not.toContain('bulk-placeholder')
  await button(w, '在学').trigger('click')
  expect(w.get('.bulk-toggle').element).toBe(control.element)
  expect(w.get('.bulk-toggle').classes()).toContain('bulk-placeholder')
  await button(w, '未加入').trigger('click')
  expect(w.get('.bulk-toggle').element).toBe(control.element)
  expect(w.get('.bulk-toggle').classes()).not.toContain('bulk-placeholder')
})

it('标签快捷筛选与学习状态组合，点击标签不打开详情', async () => {
  const w = setup(); await flushPromises()
  await button(w, '全部').trigger('click')
  await w.get('[aria-label="按标签筛选：网络"]').trigger('click')
  expect((w.get('[aria-label="按标签筛选"]').element as HTMLSelectElement).value).toBe('网络')
  expect(w.find('.library-main').exists()).toBe(false)
  await button(w, '在学').trigger('click')
  expect(w.findAll('.library-table tbody tr')).toHaveLength(0)
  await button(w, '未加入').trigger('click')
  expect(w.findAll('.library-table tbody tr')).toHaveLength(1)
  await w.get('[aria-label="取消标签筛选：网络"]').trigger('click')
  expect((w.get('[aria-label="按标签筛选"]').element as HTMLSelectElement).value).toBe('')
})
