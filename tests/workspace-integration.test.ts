// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import Workspace from '../src/Workspace.vue'
import { memberA, space } from './helpers'
import type { Question, Schedule } from '../src/lib/types'

const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ rpc: api.rpc, errorMessage: (error: { message?: string }) => error.message || String(error), isUncertain: (error: { code?: string }) => !error.code }))
vi.mock('@fullcalendar/vue3', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ name: 'FullCalendar', props: ['options'], setup: () => () => h('div', { class: 'calendar-renderer' }, '日历渲染替身') }) }
})
const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

it('真实懒加载模块传导 busy/未知结果锁；重试和 KeepAlive 返回后状态正常', async () => {
  const library: Question[] = [{ id: 'q', space_id: space.id, title: '进程', answer_markdown: '答案', source: null, version: 1, uploaded_by: [memberA.id], tags: [], learning_states: [] }]
  const schedules: Schedule[] = []
  let rejectSave!: (error: unknown) => void
  let finishSchedule!: (value: Schedule) => void
  let questionAttempt = 0
  api.rpc.mockReset().mockImplementation((name: string, args: Record<string, unknown>) => {
    if (name === 'space_today') return Promise.resolve({ business_date: '2026-12-04', role_id: memberA.id, source_id: memberA.id, items: [], last_review: null })
    if (name === 'space_library') return Promise.resolve(library)
    if (name === 'space_tags') return Promise.resolve([])
    if (name === 'space_schedules') return Promise.resolve(schedules)
    if (name === 'space_save_question') {
      if (questionAttempt++ === 0) return new Promise((_resolve, reject) => { rejectSave = reject })
      return Promise.resolve({ ...library[0], id: args.p_id, title: args.p_title, answer_markdown: args.p_answer })
    }
    if (name === 'space_save_schedule') return new Promise(resolve => {
      finishSchedule = value => { schedules.push(value); resolve(value) }
    })
    throw new Error(`Unexpected RPC ${name}`)
  })
  const w = mount(Workspace, { props: { space, role: memberA } }); wrappers.push(w)
  const nav = (name: string) => w.get('nav').findAll('button').find(button => button.text() === name)!
  const button = (text: string) => w.findAll('button').find(candidate => candidate.text().includes(text))!
  const navigationLocked = () => w.get('nav').findAll('button').every(candidate => candidate.attributes('disabled') !== undefined)
  await flushPromises()
  await nav('题库').trigger('click')
  await vi.waitFor(() => expect(w.find('.library').exists()).toBe(true)); await flushPromises()
  await w.get('.search-label input').setValue('进程')
  await button('新增题目').trigger('click')
  await w.get('form.editor input').setValue('新题')
  await w.get('form.editor textarea').setValue('新答案')
  await w.get('form.editor').trigger('submit')
  expect(navigationLocked()).toBe(true)
  expect(w.text()).not.toContain('用原请求重试')
  rejectSave(new TypeError('fetch failed')); await flushPromises()
  expect(navigationLocked()).toBe(true)
  expect(w.text()).toContain('用原请求重试保存')
  await button('用原请求重试保存').trigger('click'); await flushPromises()
  const calls = api.rpc.mock.calls.filter(call => call[0] === 'space_save_question')
  expect(calls).toHaveLength(2); expect(calls[1]![1]).toEqual(calls[0]![1])
  expect(navigationLocked()).toBe(false)
  await nav('学习日程').trigger('click')
  await vi.waitFor(() => expect(w.find('.calendar').exists()).toBe(true)); await flushPromises()
  const calendarOptions = w.findComponent({ name: 'FullCalendar' }).props('options') as { select(arg: { start: Date; end: Date }): void }
  calendarOptions.select({ start: new Date('2026-12-04T10:07:00+08:00'), end: new Date('2026-12-04T11:23:00+08:00') })
  await flushPromises()
  expect(navigationLocked()).toBe(true)
  expect(w.text()).not.toContain('用原请求重试')
  const args = api.rpc.mock.calls.find(call => call[0] === 'space_save_schedule')![1]
  finishSchedule({ id: args.p_id, title: args.p_title, starts_at: args.p_start, ends_at: args.p_end, member_id: args.p_member, created_by: memberA.id, version: 1, legacy_schedule_id: null })
  await flushPromises(); expect(navigationLocked()).toBe(false)
  await nav('题库').trigger('click'); await flushPromises()
  expect((w.get('.search-label input').element as HTMLInputElement).value).toBe('进程')
  expect(w.find('form.editor').exists()).toBe(false)
})
