// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import Workspace from '../src/Workspace.vue'
import type { Today } from '../src/lib/types'
import { item, memberA, memberB, space } from './helpers'

const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ rpc: api.rpc, errorMessage: (e: { message?: string }) => e.message || String(e), isUncertain: (e: { code?: string }) => !e.code }))
vi.mock('../src/features/questions/QuestionLibrary.vue', () => ({ default: { template: '<div>题库</div>' } }))
vi.mock('../src/features/calendar/StudyCalendar.vue', () => ({ default: { template: '<div>学习日程</div>' } }))
let today: Today
const wrappers: ReturnType<typeof mount>[] = []
function workspace(role = memberA) { const w = mount(Workspace, { props: { space, role } }); wrappers.push(w); return w }
function read(args: Record<string, string>) { return { ...structuredClone(today), role_id: args.p_role, source_id: args.p_source, items: structuredClone(today.items.filter(i => i.uploaded_by.includes(args.p_source!))) } }
const button = (w: ReturnType<typeof mount>, text: string) => w.findAll('button').find(b => b.text().includes(text))!
beforeEach(() => {
  today = { business_date: '2026-12-04', role_id: memberA.id, source_id: memberA.id, items: [item()], last_review: null }
  api.rpc.mockReset().mockImplementation(async (name: string, args: Record<string, string>) => name === 'space_today' ? read(args) : { record_id: 'r1', due_date: '2026-12-05', version: 2 })
})
afterEach(() => wrappers.splice(0).forEach(w => w.unmount()))
it('不确定评价保留卡片并原请求重试，确认才换题', async () => {
  const w = workspace(); await flushPromises()
  await button(w, '开始复习').trigger('click'); await flushPromises()
  await button(w, '看答案').trigger('click')
  api.rpc.mockImplementation(async (name: string, args: Record<string, string>) => {
    if (name === 'space_submit') throw new TypeError('Failed to fetch')
    return read(args)
  })
  await w.find('.ratings .primary').trigger('click'); await flushPromises()
  expect(w.find('.answer').text()).toBe('答案')
  expect(w.find('.role-switch button').attributes('disabled')).toBeDefined()
  const request = api.rpc.mock.calls.find(c => c[0] === 'space_submit')![1]
  api.rpc.mockImplementation(async (name: string, args: Record<string, string>) => {
    if (name === 'space_submit') {
      today.items[0]!.pending = false; today.items[0]!.can_start = false; today.items[0]!.completed_today = true
      today.last_review = { record_id: 'r1', question_id: 'q1', version: 2 }
      return { record_id: 'r1', due_date: '2026-12-05', version: 2 }
    }
    return read(args)
  })
  await button(w, '重试保存').trigger('click'); await flushPromises()
  const calls = api.rpc.mock.calls.filter(c => c[0] === 'space_submit')
  expect(calls).toHaveLength(2); expect(calls[1]![1]).toEqual(request)
  expect(request.p_role).toBe(memberA.id)
  expect(w.find('.review-card').exists()).toBe(false)
  expect(w.text()).toContain('撤销上次评价')
})
it('切来源只改来源，答题角色不变，浏览不标记学习', async () => {
  today.items.push(item('partner-question', { uploaded_by: [memberB.id], learned: false, pending: false, version: 0, reason: 'unlearned' }))
  const w = workspace(); await flushPromises()
  await button(w, '从小陈的题里选').trigger('click'); await flushPromises()
  expect(api.rpc).toHaveBeenLastCalledWith('space_today', { p_space: space.id, p_role: memberA.id, p_source: memberB.id })
  expect(api.rpc.mock.calls.some(c => c[0] !== 'space_today')).toBe(false)
  await w.find('.pick-row button').trigger('click'); await flushPromises()
  expect(w.find('.card-top').text()).toContain('答题人：小玲')
  expect(w.find('.review-card h2').text()).toBe('partner-question')
})
it('跳过不写评价，轮末可重做或退出', async () => {
  const w = workspace(); await flushPromises()
  await button(w, '随机开始').trigger('click'); await flushPromises()
  await button(w, '暂时跳过').trigger('click')
  expect(w.text()).toContain('复习跳过的题')
  expect(api.rpc.mock.calls.some(c => c[0] === 'space_submit')).toBe(false)
  await button(w, '复习跳过的题').trigger('click')
  expect(w.find('.review-card').exists()).toBe(true)
  await button(w, '回到题单').trigger('click')
  expect(w.find('.review-card').exists()).toBe(false)
})
it('切到其他模块卸载题卡快捷键，返回后保留本轮且答案折起', async () => {
  const w = workspace(); await flushPromises()
  await button(w, '开始复习').trigger('click'); await flushPromises()
  await button(w, '看答案').trigger('click')
  await w.find('nav').findAll('button').find(b => b.text() === '题库')!.trigger('click'); await flushPromises()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))
  expect(api.rpc.mock.calls.some(c => c[0] === 'space_submit')).toBe(false)
  expect(w.find('.review-card').exists()).toBe(false)
  await w.find('nav').findAll('button').find(b => b.text() === '今日复习')!.trigger('click'); await flushPromises()
  expect(w.find('.review-card').exists()).toBe(true)
  expect(w.find('.answer').exists()).toBe(false)
})

it('旧角色写入迟到不污染新角色页面', async () => {
  let finish: ((value: unknown) => void) | undefined
  const w = workspace(); await flushPromises()
  await button(w, '开始复习').trigger('click'); await flushPromises()
  await button(w, '看答案').trigger('click')
  api.rpc.mockImplementation((name: string, args: Record<string, string>) => name === 'space_submit' ? new Promise(resolve => { finish = resolve }) : Promise.resolve(read(args)))
  await w.find('.ratings .primary').trigger('click')
  const request = api.rpc.mock.calls.find(c => c[0] === 'space_submit')![1]
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  today.items = [item('小陈自己的题', { uploaded_by: [memberB.id] })]
  const next = workspace(memberB); await flushPromises()
  finish!({ record_id: 'old', due_date: '2026-12-05', version: 2 }); await flushPromises()
  expect(request.p_role).toBe(memberA.id)
  expect(next.text()).toContain('答题人：小陈')
  expect(next.text()).not.toContain('已保存')
  expect(next.text()).not.toContain('q1')
})
