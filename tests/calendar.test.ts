// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { DateTime } from 'luxon'

const rpcMock = vi.fn()
vi.mock('../src/lib/supabase', () => ({
  rpc: (...args: unknown[]) => rpcMock(...args),
  errorMessage: (cause: unknown) => (cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : String(cause)),
  isUncertain: (cause: unknown) => !!(cause && typeof cause === 'object' && 'uncertain' in cause && cause.uncertain),
  supabase: null,
}))
vi.mock('@fullcalendar/vue3', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'FullCalendar',
      props: { options: { type: Object, required: false } },
      setup: () => () => h('div', { class: 'fc-stub' }),
    }),
  }
})
vi.mock('@fullcalendar/daygrid', () => ({ default: {} }))
vi.mock('@fullcalendar/timegrid', () => ({ default: {} }))
vi.mock('@fullcalendar/interaction', () => ({ default: {} }))
vi.mock('@fullcalendar/luxon3', () => ({ default: {} }))
vi.mock('@fullcalendar/core/locales/zh-cn', () => ({ default: { code: 'zh-cn' } }))

import StudyCalendar from '../src/features/calendar/StudyCalendar.vue'
import type { Schedule } from '../src/lib/types'
import {
  canEdit, defaultView, filterStorageKey, participantLabel, queryWindow, readFilter,
  toPayload, validateForm, visibleSchedules, writeFilter,
} from '../src/features/calendar/schedule'

const members = [
  { id: 'r1', space_id: 's1', nickname: '小玲', color: '#2f6f4f' },
  { id: 'r2', space_id: 's1', nickname: '小陈', color: '#8a5a34' },
]
const schedules: Schedule[] = [
  { id: 'sch1', title: '小玲背题', starts_at: '2026-12-08T19:00:00+08:00', ends_at: '2026-12-08T19:30:00+08:00', participant_ids: ['r1'], created_by: 'r1', version: 2 },
  { id: 'sch2', title: '小陈跑步', starts_at: '2026-12-09T07:00:00+08:00', ends_at: '2026-12-09T08:00:00+08:00', participant_ids: ['r2'], created_by: 'r2', version: 1 },
  { id: 'sch3', title: '两人互测', starts_at: '2026-12-09T20:00:00+08:00', ends_at: '2026-12-09T20:40:00+08:00', participant_ids: ['r1', 'r2'], created_by: 'r1', version: 5 },
]

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => { map.delete(key) },
    setItem: (key: string, value: string) => { map.set(key, value) },
  } as Storage
}

describe('日程纯逻辑', () => {
  it('手机默认日视图，桌面默认周视图', () => {
    expect(defaultView(390)).toBe('timeGridDay')
    expect(defaultView(1280)).toBe('timeGridWeek')
  })

  it('角色筛选按空间记在 localStorage', () => {
    const storage = memoryStorage()
    expect(readFilter('s1', storage)).toBe('mine')
    writeFilter('s1', 'both', storage)
    expect(storage.getItem(filterStorageKey('s1'))).toBe('both')
    expect(readFilter('s1', storage)).toBe('both')
    expect(readFilter('s2', storage)).toBe('mine')
  })

  it('「两人」显示双方全部安排（含共同），不是只显示共同', () => {
    expect(visibleSchedules(schedules, 'mine', 'r1', 'r2').map(item => item.id)).toEqual(['sch1', 'sch3'])
    expect(visibleSchedules(schedules, 'partner', 'r1', 'r2').map(item => item.id)).toEqual(['sch2', 'sch3'])
    expect(visibleSchedules(schedules, 'both', 'r1', 'r2').map(item => item.id)).toEqual(['sch1', 'sch2', 'sch3'])
  })

  it('事件文字写昵称或两人，不只靠颜色', () => {
    expect(participantLabel(['r1', 'r2'], members)).toBe('两人')
    expect(participantLabel(['r1'], members)).toBe('小玲')
  })

  it('个人安排只有参与角色可改', () => {
    expect(canEdit(schedules[0], 'r1')).toBe(true)
    expect(canEdit(schedules[0], 'r2')).toBe(false)
    expect(canEdit(schedules[2], 'r2')).toBe(true)
  })

  it('结束必须晚于开始，新建参与者须含当前角色', () => {
    const base = { id: null, title: '安排', start: '2026-12-09T20:00', end: '2026-12-09T21:00', participants: ['r1'], version: null }
    expect(validateForm(base, 'r1', true)).toBe('')
    expect(validateForm({ ...base, end: '2026-12-09T20:00' }, 'r1', true)).toContain('结束时间必须晚于开始时间')
    expect(validateForm({ ...base, title: '  ' }, 'r1', true)).toContain('请填写日程标题')
    expect(validateForm({ ...base, participants: ['r2'] }, 'r1', true)).toContain('必须包含当前角色')
  })

  it('只查可见时间窗', () => {
    const day = queryWindow('timeGridDay', '2026-12-09T12:00:00+08:00')
    expect(DateTime.fromISO(day.end).diff(DateTime.fromISO(day.start), 'hours').hours).toBe(24)
    const week = queryWindow('timeGridWeek', '2026-12-09T12:00:00+08:00')
    expect(DateTime.fromISO(week.end).diff(DateTime.fromISO(week.start), 'days').days).toBe(7)
    const month = queryWindow('dayGridMonth', '2026-12-09T12:00:00+08:00')
    expect(DateTime.fromISO(month.end).diff(DateTime.fromISO(month.start), 'days').days).toBe(42)
  })

  it('新建日程用 request id 作稳定 id，时间带上海时区', () => {
    const payload = toPayload('s1', 'r1', { id: null, title: ' 互测 ', start: '2026-12-09T20:00', end: '2026-12-09T20:40', participants: ['r1', 'r2'], version: null }, 'req-1')
    expect(payload.p_id).toBe('req-1')
    expect(payload.p_start).toBe('2026-12-09T20:00:00+08:00')
    expect(payload.p_expected_version).toBeNull()
    expect(payload.p_participants).toEqual(['r1', 'r2'])
  })
})

const calls: { name: string; args: Record<string, unknown> }[] = []
let handler: (name: string, args: Record<string, unknown>) => unknown = name => (name === 'space_schedules' ? schedules : {})
const wrappers: ReturnType<typeof mount>[] = []

beforeEach(() => {
  localStorage.clear()
  calls.length = 0
  handler = name => (name === 'space_schedules' ? schedules : {})
  rpcMock.mockReset()
  rpcMock.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args })
    const result = handler(name, args)
    if (result && typeof result === 'object' && 'reject' in result) throw (result as { reject: unknown }).reject
    return result
  })
})
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()) })

async function mountCalendar() {
  const wrapper = mount(StudyCalendar, { props: { spaceId: 's1', role: members[0], members } })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

function optionsOf(wrapper: ReturnType<typeof mount>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return wrapper.findComponent({ name: 'FullCalendar' }).props('options') as Record<string, any>
}

describe('学习日程组件', () => {
  it('按可见时间窗查询，默认筛选我，可切两人并记住', async () => {
    const wrapper = await mountCalendar()
    const list = calls.filter(call => call.name === 'space_schedules')
    expect(list).toHaveLength(1)
    expect(typeof list[0].args.p_start).toBe('string')
    expect(typeof list[0].args.p_end).toBe('string')
    const buttons = wrapper.findAll('.filter button')
    expect(buttons.map(button => button.text())).toEqual(['我', '小陈', '两人'])
    expect(buttons[0].classes()).toContain('selected')
    expect(optionsOf(wrapper).events).toHaveLength(2)
    await buttons[2].trigger('click')
    await flushPromises()
    expect(localStorage.getItem(filterStorageKey('s1'))).toBe('both')
    expect(optionsOf(wrapper).events).toHaveLength(3)
  })

  it('日历中文、上海时区、可拖动，今天按钮由工具栏提供', async () => {
    const wrapper = await mountCalendar()
    const options = optionsOf(wrapper)
    expect(options.timeZone).toBe('Asia/Shanghai')
    expect(options.locale).toEqual({ code: 'zh-cn' })
    expect(options.editable).toBe(true)
    expect(options.buttonText.today).toBe('今天')
    expect(options.headerToolbar.right).toContain('dayGridMonth')
  })

  it('点空白建日程：默认当前角色，结束早于开始被拦下', async () => {
    const wrapper = await mountCalendar()
    const options = optionsOf(wrapper)
    options.dateClick({ date: new Date('2026-12-10T10:12:00+08:00') })
    await flushPromises()
    const form = wrapper.find('form.schedule-form')
    expect(form.exists()).toBe(true)
    expect((form.findAll('input')[0].element as HTMLInputElement).value).toBe('')
    expect((form.findAll('input')[3].element as HTMLInputElement).checked).toBe(true)
    await form.findAll('input')[1].setValue('2026-12-10T11:00')
    await form.findAll('input')[0].setValue('临时安排')
    await form.findAll('input')[2].setValue('2026-12-10T10:00')
    await form.trigger('submit')
    await flushPromises()
    expect(wrapper.find('.error').text()).toContain('结束时间必须晚于开始时间')
    expect(calls.some(call => call.name === 'space_save_schedule')).toBe(false)
  })

  it('保存新建日程使用版本 null 与固定角色', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).dateClick({ date: new Date('2026-12-10T10:00:00+08:00') })
    await flushPromises()
    const form = wrapper.find('form.schedule-form')
    await form.findAll('input')[0].setValue('晚间互测')
    handler = name => (name === 'space_save_schedule'
      ? { id: 'new-1', title: '晚间互测', starts_at: '2026-12-10T10:00:00+08:00', ends_at: '2026-12-10T10:30:00+08:00', participant_ids: ['r1'], created_by: 'r1', version: 1 }
      : schedules)
    await form.trigger('submit')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_role).toBe('r1')
    expect(save?.args.p_expected_version).toBeNull()
    expect(save?.args.p_participants).toEqual(['r1'])
    expect(typeof save?.args.p_request_id).toBe('string')
    expect(wrapper.find('form.schedule-form').exists()).toBe(false)
  })

  it('点事件表单修改，沿用服务端版本', async () => {
    const wrapper = await mountCalendar()
    await wrapper.findAll('.filter button')[2].trigger('click')
    optionsOf(wrapper).eventClick({ event: { id: 'sch3' } })
    await flushPromises()
    const form = wrapper.find('form.schedule-form')
    expect((form.findAll('input')[0].element as HTMLInputElement).value).toBe('两人互测')
    handler = name => (name === 'space_save_schedule' ? { ...schedules[2], title: '两人互测（改）', version: 6 } : schedules)
    await form.trigger('submit')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_id).toBe('sch3')
    expect(save?.args.p_expected_version).toBe(5)
  })

  it('删除日程走版本检查', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).eventClick({ event: { id: 'sch1' } })
    await flushPromises()
    handler = name => (name === 'space_delete_schedule' ? { deleted: true } : schedules)
    await wrapper.find('form.schedule-form .secondary').trigger('click')
    await flushPromises()
    const remove = calls.find(call => call.name === 'space_delete_schedule')
    expect(remove?.args.p_id).toBe('sch1')
    expect(remove?.args.p_expected_version).toBe(2)
    expect(remove?.args.p_role).toBe('r1')
  })

  it('拖动遇到明确冲突时恢复原位并刷新', async () => {
    const wrapper = await mountCalendar()
    const revert = vi.fn()
    handler = name => (name === 'space_save_schedule' ? { reject: Object.assign(new Error('VERSION_CONFLICT'), { uncertain: false }) } : schedules)
    optionsOf(wrapper).eventDrop({
      event: { id: 'sch1', start: new Date('2026-12-08T21:00:00+08:00'), end: new Date('2026-12-08T21:30:00+08:00') },
      revert,
    })
    await flushPromises()
    expect(revert).toHaveBeenCalled()
    expect(wrapper.find('.error').text()).toContain('VERSION_CONFLICT')
    expect(calls.filter(call => call.name === 'space_schedules')).toHaveLength(2)
  })

  it('拖动网络不确定时保留原请求位置，重试内容完全一致', async () => {
    const wrapper = await mountCalendar()
    const revert = vi.fn()
    handler = name => (name === 'space_save_schedule' ? { reject: Object.assign(new Error('网关超时'), { uncertain: true }) } : schedules)
    optionsOf(wrapper).eventDrop({
      event: { id: 'sch1', start: new Date('2026-12-08T21:00:00+08:00'), end: new Date('2026-12-08T21:30:00+08:00') },
      revert,
    })
    await flushPromises()
    expect(revert).not.toHaveBeenCalled()
    expect(wrapper.find('.error').text()).toContain('网络未能确认保存结果')
    const first = calls.find(call => call.name === 'space_save_schedule')
    handler = name => (name === 'space_save_schedule' ? { ...schedules[0], starts_at: '2026-12-08T21:00:00+08:00', ends_at: '2026-12-08T21:30:00+08:00', version: 3 } : schedules)
    await wrapper.findAll('button').find(button => button.text().includes('用原请求重试'))?.trigger('click')
    await flushPromises()
    const saves = calls.filter(call => call.name === 'space_save_schedule')
    expect(saves).toHaveLength(2)
    expect(saves[1].args).toEqual(saves[0].args)
    expect(first?.args.p_expected_version).toBe(2)
  })

  it('非参与角色不能拖动个人安排', async () => {
    const wrapper = await mountCalendar()
    await wrapper.findAll('.filter button')[2].trigger('click')
    const revert = vi.fn()
    optionsOf(wrapper).eventDrop({
      event: { id: 'sch2', start: new Date('2026-12-09T07:30:00+08:00'), end: new Date('2026-12-09T08:30:00+08:00') },
      revert,
    })
    await flushPromises()
    expect(revert).toHaveBeenCalled()
    expect(wrapper.find('.error').text()).toContain('个人安排只有参与角色可以修改')
    expect(calls.some(call => call.name === 'space_save_schedule')).toBe(false)
  })

  it('删除超时不关闭表单，重试仍用同一 id 与同一 request', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).eventClick({ event: { id: 'sch1' } })
    await flushPromises()
    handler = () => ({ reject: Object.assign(new Error('网关超时'), { uncertain: true }) })
    await wrapper.find('form.schedule-form .secondary').trigger('click')
    await flushPromises()
    const first = calls.find(call => call.name === 'space_delete_schedule')
    expect(wrapper.find('form.schedule-form').exists()).toBe(true)
    expect(wrapper.find('.error').text()).toContain('网络未能确认删除结果')
    // 结果不明时仍锁住父页面，避免切角色丢掉待确认的删除
    expect(wrapper.emitted('busy')?.at(-1)).toEqual([true])
    handler = name => (name === 'space_delete_schedule' ? { deleted: true } : schedules)
    await wrapper.findAll('button').find(button => button.text().includes('用原请求重试删除'))?.trigger('click')
    await flushPromises()
    const deletes = calls.filter(call => call.name === 'space_delete_schedule')
    expect(deletes).toHaveLength(2)
    expect(deletes[1].args).toEqual(deletes[0].args)
    expect(deletes[1].args.p_id).toBe(first?.args.p_id)
    expect(deletes[1].args.p_request_id).toBe(first?.args.p_request_id)
    expect(wrapper.find('form.schedule-form').exists()).toBe(false)
    expect(wrapper.emitted('busy')?.at(-1)).toEqual([false])
  })

  it('旧日期窗口的迟到响应不覆盖新窗口', async () => {
    const pending: ((value: Schedule[]) => void)[] = []
    handler = name => (name === 'space_schedules' ? new Promise<Schedule[]>(resolve => { pending.push(resolve) }) : {})
    const wrapper = await mountCalendar()
    optionsOf(wrapper).datesSet({ view: { type: 'timeGridDay' }, startStr: '2026-12-20T00:00:00+08:00' })
    await flushPromises()
    expect(pending).toHaveLength(2)
    pending[1]([{ id: 'new-window', title: '新窗口', starts_at: '2026-12-20T09:00:00+08:00', ends_at: '2026-12-20T10:00:00+08:00', participant_ids: ['r1'], created_by: 'r1', version: 1 }])
    await flushPromises()
    pending[0]([{ id: 'old-window', title: '旧窗口', starts_at: '2026-12-08T09:00:00+08:00', ends_at: '2026-12-08T10:00:00+08:00', participant_ids: ['r1'], created_by: 'r1', version: 1 }])
    await flushPromises()
    expect(optionsOf(wrapper).events.map((event: { id: string }) => event.id)).toEqual(['new-window'])
  })
})