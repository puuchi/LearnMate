// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import Workspace from '../src/Workspace.vue'
import type { Today, TodayItem } from '../src/lib/types'
import { item, memberA, memberB, memberC, space } from './helpers'
const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ rpc: api.rpc, errorMessage: (e: { message?: string }) => e.message || String(e), isUncertain: (e: { code?: string }) => !e.code }))
vi.mock('../src/features/questions/QuestionLibrary.vue', () => ({ default: { template: '<div>题库</div>' } }))
vi.mock('../src/features/calendar/StudyCalendar.vue', () => ({ default: { template: '<div>学习日程</div>' } }))
let today: Today
const wrappers: ReturnType<typeof mount>[] = []
function workspace(role = memberA, members = space.members) { const w = mount(Workspace, { props: { space: { ...space, members }, role } }); wrappers.push(w); return w }
function read(args: Record<string, unknown>) {
  return { ...structuredClone(today), role_id: args.p_role, source_id: args.p_source ?? null,
    items: structuredClone(today.items.filter(i => i.is_trial === (args.p_scope === 'trial') && (!args.p_source || i.uploaded_by.includes(String(args.p_source))) && (!args.p_tag || i.tags.includes(String(args.p_tag))))) }
}
const button = (w: ReturnType<typeof mount>, text: string) => w.findAll('button').find(b => b.text().includes(text))!
function standard(name: string, args: Record<string, unknown>) { return name === 'space_tags' ? [] : name === 'space_today' ? read(args) : { record_id: 'r1', due_date: '2026-12-05', version: 2, is_trial: false } }
beforeEach(() => {
  today = { business_date: '2026-12-04', role_id: memberA.id, source_id: null, items: [item()], last_review: null }
  api.rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => standard(name, args))
})
afterEach(() => wrappers.splice(0).forEach(w => w.unmount()))
it('不确定评价保留卡片及再问选择，原请求确认后才换题', async () => {
  const w = workspace(); await flushPromises()
  await button(w, '开始复习').trigger('click'); await flushPromises()
  await button(w, '看答案').trigger('click')
  await w.get('.review-card input[type="checkbox"]').setValue(true)
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => { if (name === 'space_submit') throw new TypeError('Failed to fetch'); return standard(name, args) })
  await w.get('.ratings .primary').trigger('click'); await flushPromises()
  expect(w.get('.answer').text()).toBe('答案')
  expect(w.get('.role-switch button').attributes('disabled')).toBeDefined()
  const request = api.rpc.mock.calls.find(call => call[0] === 'space_submit')![1]
  expect(request).toMatchObject({ p_role: memberA.id, p_again: true, p_trial: false })
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'space_submit') { Object.assign(today.items[0]!, { pending: false, can_start: true, completed_today: true, reason: 'again', practice_again_on: today.business_date }); today.last_review = { record_id: 'r1', question_id: 'q1', version: 2 }; return { record_id: 'r1', due_date: '2026-12-05', version: 2 } }
    return standard(name, args)
  })
  await button(w, '重试保存').trigger('click'); await flushPromises()
  const calls = api.rpc.mock.calls.filter(call => call[0] === 'space_submit')
  expect(calls).toHaveLength(2); expect(calls[1]![1]).toEqual(request)
  expect(w.find('.review-card').exists()).toBe(false)
  expect(w.text()).toContain('留待再问 1')
  expect(w.text()).toContain('只练留待再问')
})
it('正式清单汇总已加入的他人题，上传人和标签筛选不改变答题人', async () => {
  today.items.push(item('partner-question', { uploaded_by: [memberB.id], tags: ['操作系统'] }))
  const w = workspace(); await flushPromises()
  expect(w.text()).toContain('待复习 2')
  await w.findAll('.review-toolbar select')[1]!.setValue(memberB.id); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_today', { p_space: space.id, p_role: memberA.id, p_source: memberB.id, p_scope: 'learning', p_tag: null })
  expect(api.rpc.mock.calls.some(call => !['space_today', 'space_tags'].includes(call[0]))).toBe(false)
  await button(w, '选题').trigger('click')
  await w.get('.pick-row button').trigger('click'); await flushPromises()
  expect(w.get('.card-top').text()).toContain('答题人：小玲')
  expect(w.get('.review-card h2').text()).toBe('partner-question')
})
it('跳过不写评价，轮末可重做或退出', async () => {
  const w = workspace(); await flushPromises()
  await button(w, '随机开始').trigger('click'); await flushPromises()
  await button(w, '暂时跳过').trigger('click')
  expect(w.text()).toContain('复习跳过的题')
  expect(api.rpc.mock.calls.some(call => call[0] === 'space_submit')).toBe(false)
  await button(w, '复习跳过的题').trigger('click')
  expect(w.find('.review-card').exists()).toBe(true)
  await button(w, '回到题单').trigger('click'); expect(w.find('.review-card').exists()).toBe(false)
})
it('切到其他模块卸载题卡快捷键，返回后保留本轮且答案折起', async () => {
  const w = workspace(); await flushPromises()
  await button(w, '开始复习').trigger('click'); await flushPromises(); await button(w, '看答案').trigger('click')
  await w.get('nav').findAll('button').find(b => b.text() === '题库')!.trigger('click'); await flushPromises()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))
  expect(api.rpc.mock.calls.some(call => call[0] === 'space_submit')).toBe(false)
  await w.get('nav').findAll('button').find(b => b.text() === '今日复习')!.trigger('click'); await flushPromises()
  expect(w.find('.review-card').exists()).toBe(true); expect(w.find('.answer').exists()).toBe(false)
})
it('旧角色写入迟到不污染新角色页面', async () => {
  let finish!: (value: unknown) => void
  const w = workspace(); await flushPromises()
  await button(w, '开始复习').trigger('click'); await flushPromises(); await button(w, '看答案').trigger('click')
  api.rpc.mockImplementation((name: string, args: Record<string, unknown>) => name === 'space_submit' ? new Promise(resolve => { finish = resolve }) : Promise.resolve(standard(name, args)))
  await w.get('.ratings .primary').trigger('click')
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  today.items = [item('小陈自己的题', { uploaded_by: [memberB.id] })]
  const next = workspace(memberB); await flushPromises()
  finish({ record_id: 'old', due_date: '2026-12-05', version: 2 }); await flushPromises()
  expect(next.text()).toContain('答题人：小陈'); expect(next.text()).not.toContain('已保存')
})
it('第三成员可被选中并读取、评价无答案题', async () => {
  today.items = [item('第三成员题', { uploaded_by: [memberC.id], answer_markdown: '' })]
  const w = workspace(memberC, [memberA, memberB, memberC]); await flushPromises()
  expect(w.findAll('.role-switch button')).toHaveLength(3)
  expect(w.findAll('.review-toolbar select')[1]!.findAll('option')).toHaveLength(4)
  await button(w, '开始复习').trigger('click'); await flushPromises()
  await w.get('.ratings .primary').trigger('click'); await flushPromises()
  expect(api.rpc.mock.calls.find(call => call[0] === 'space_submit')![1].p_role).toBe(memberC.id)
})

it('试答后同日加入，仍是正式清单当天新待复习题', async () => {
  const trial: TodayItem = item('trial-q', { is_trial: true, learned: false, version: 0, pending: true, due_date: null, first_learned_on: null, reason: 'unlearned', uploaded_by: [memberB.id], answer_markdown: '' })
  today.items = [trial]
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'space_submit') {
      expect(args.p_trial).toBe(true)
      Object.assign(trial, { version: 1, completed_today: true, pending: false, can_start: false })
      today.last_review = { record_id: 'trial-record', question_id: trial.question_id, version: 1 }
      return { record_id: 'trial-record', due_date: null, version: 1, is_trial: true }
    }
    if (name === 'space_mark_learned') {
      Object.assign(trial, { is_trial: false, learned: true, version: 1, first_learned_on: today.business_date, due_date: today.business_date, stage: 1, reinforcement: false, completed_today: false, pending: true, can_start: true, reason: 'new' })
      today.last_review = null
      return { count: 1 }
    }
    return standard(name, args)
  })
  const w = workspace(); await flushPromises()
  expect(w.text()).toContain('待复习 0')
  await w.findAll('.review-toolbar select')[0]!.setValue('trial'); await flushPromises()
  await button(w, '开始复习').trigger('click'); await flushPromises()
  await w.get('.ratings .primary').trigger('click'); await flushPromises()
  expect(w.text()).toContain('不生成复习日期')
  await button(w, '加入我的学习清单').trigger('click'); await flushPromises()
  expect(w.text()).toContain('待复习 1')
  expect(w.text()).toContain('已完成 0')
  expect((w.findAll('.review-toolbar select')[0]!.element as HTMLSelectElement).value).toBe('learning')
})

it('刷新题单时同步刷新标签，不要求整页重启才看到新增标签', async () => {
  let names: string[] = []
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name === 'space_tags' ? names : standard(name, args))
  const w = workspace(); await flushPromises()
  expect(w.findAll('.review-toolbar select')[2]!.findAll('option')).toHaveLength(1)
  names = ['操作系统']
  await button(w, '刷新题单').trigger('click'); await flushPromises()
  expect(w.findAll('.review-toolbar select')[2]!.text()).toContain('操作系统')
})
