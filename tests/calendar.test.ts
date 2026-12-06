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
  ALL_MEMBERS, canEdit, defaultView, durationLabel, eventEndsAt, filterStorageKey, finishForm, formatRange,
  isRunning, memberLabel, queryWindow, readFilter, startForm, toPayload, validateForm,
  visibleSchedules, writeFilter,
} from '../src/features/calendar/schedule'

const members = [
  { id: 'r1', space_id: 's1', nickname: '小玲', color: '#2f6f4f' },
  { id: 'r2', space_id: 's1', nickname: '小陈', color: '#8a5a34' },
  { id: 'r3', space_id: 's1', nickname: '小周', color: '#3366ff' },
]
/** 第三位成员也能有自己的记录；成员之间时间可以重叠。 */
const baseSchedules: Schedule[] = [
  { id: 'sch1', title: '小玲背题', starts_at: '2026-12-08T19:00:00+08:00', ends_at: '2026-12-08T19:30:00+08:00', member_id: 'r1', created_by: 'r1', version: 2, legacy_schedule_id: null },
  { id: 'sch2', title: '小陈跑步', starts_at: '2026-12-09T07:00:00+08:00', ends_at: '2026-12-09T08:00:00+08:00', member_id: 'r2', created_by: 'r2', version: 1, legacy_schedule_id: null },
  { id: 'sch3', title: '小周默写', starts_at: '2026-12-09T20:00:00+08:00', ends_at: '2026-12-09T20:40:00+08:00', member_id: 'r3', created_by: 'r1', version: 5, legacy_schedule_id: 'legacy-1' },
  { id: 'run1', title: '', starts_at: '2026-12-09T21:00:00+08:00', ends_at: null, member_id: 'r2', created_by: 'r1', version: 3, legacy_schedule_id: null },
]
/** 组件内部会就地替换已保存的行，每个用例都从基线复制一份，避免用例之间串扰。 */
let schedules: Schedule[] = baseSchedules.map(item => ({ ...item }))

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

describe('时间记录纯逻辑', () => {
  it('手机和桌面均默认整周视图', () => {
    expect(defaultView(390)).toBe('timeGridWeek')
    expect(defaultView(1280)).toBe('timeGridWeek')
  })

  it('默认全体成员；成员筛选按空间记在 localStorage，旧值退回全体', () => {
    const storage = memoryStorage()
    const ids = ['r1', 'r2', 'r3']
    expect(readFilter('s1', ids, storage)).toBe(ALL_MEMBERS)
    writeFilter('s1', 'r2', storage)
    expect(storage.getItem(filterStorageKey('s1'))).toBe('r2')
    expect(readFilter('s1', ids, storage)).toBe('r2')
    expect(readFilter('s2', ids, storage)).toBe(ALL_MEMBERS)
    storage.setItem(filterStorageKey('s1'), 'both')
    expect(readFilter('s1', ids, storage)).toBe(ALL_MEMBERS)
    storage.setItem(filterStorageKey('s1'), 'r9')
    expect(readFilter('s1', ids, storage)).toBe(ALL_MEMBERS)
  })

  it('默认显示全体成员记录，可按任一成员筛选，成员时间允许重叠', () => {
    expect(visibleSchedules(schedules, ALL_MEMBERS).map(item => item.id)).toEqual(['sch1', 'sch2', 'sch3', 'run1'])
    expect(visibleSchedules(schedules, 'r2').map(item => item.id)).toEqual(['sch2', 'run1'])
    expect(visibleSchedules(schedules, 'r3').map(item => item.id)).toEqual(['sch3'])
    expect(visibleSchedules(schedules.filter(item => item.member_id === 'r2'), ALL_MEMBERS)).toHaveLength(2)
  })

  it('标签写归属成员昵称，没有「两人/唯一搭档」的说法', () => {
    expect(memberLabel('r1', members)).toBe('小玲')
    expect(memberLabel('r3', members)).toBe('小周')
    expect(memberLabel('nobody', members)).toBe('未指定成员')
  })

  it('空间内任意角色都能编辑任何成员记录', () => {
    expect(canEdit('r1')).toBe(true)
    expect(canEdit('r3')).toBe(true)
    expect(canEdit('')).toBe(false)
  })

  it('进行中的记录 ends_at 为空，按最小块渲染且文字标进行中', () => {
    const running = schedules[3]
    expect(isRunning(running)).toBe(true)
    expect(isRunning(schedules[0])).toBe(false)
    expect(eventEndsAt(running)).toBe('2026-12-09T21:15:00.000+08:00')
    expect(formatRange(running.starts_at, running.ends_at)).toContain('进行中')
  })

  it('标题可空，结束可空；填了结束就必须晚于开始', () => {
    const base = startForm(new Date('2026-12-10T10:12:00+08:00'), 'r1')
    expect(base.end).toBe('')
    expect(base.title).toBe('')
    expect(validateForm(base)).toBe('')
    expect(validateForm({ ...base, end: '2026-12-10T11:00' })).toBe('')
    expect(validateForm({ ...base, start: '2026-12-10T11:00', end: '2026-12-10T10:00' })).toContain('结束时间必须晚于开始时间')
    expect(validateForm({ ...base, title: 'x'.repeat(201) })).toContain('标题最多 200 字')
    expect(validateForm({ ...base, member_id: '' })).toContain('请选择归属成员')
    expect(validateForm({ ...base, start: '' })).toContain('请填写有效的开始时间')
  })

  it('新建用 request id 作稳定 id，进行中发送 p_end null 与归属成员', () => {
    const form = startForm(new Date('2026-12-09T20:00:00+08:00'), 'r3')
    const payload = toPayload('s1', 'r1', form, 'req-1')
    expect(payload.p_id).toBe('req-1')
    expect(payload.p_start).toBe('2026-12-09T20:00:00+08:00')
    expect(payload.p_end).toBeNull()
    expect(payload.p_member).toBe('r3')
    expect(payload.p_expected_version).toBeNull()
    expect(payload.p_title).toBe('')
  })

  it('结束记录沿用同一条 id 与版本，只补结束时间', () => {
    const snapshot = finishForm(schedules[3], new Date('2026-12-09T21:05:00+08:00'))
    const payload = toPayload('s1', 'r1', snapshot, 'req-2')
    expect(payload.p_id).toBe('run1')
    expect(payload.p_expected_version).toBe(3)
    expect(payload.p_member).toBe('r2')
    expect(payload.p_end).toBe('2026-12-09T21:05:00+08:00')
    expect(payload.p_start).toBe('2026-12-09T21:00:00+08:00')
  })

  it('只查可见时间窗', () => {
    const day = queryWindow('timeGridDay', '2026-12-09T12:00:00+08:00')
    expect(DateTime.fromISO(day.end).diff(DateTime.fromISO(day.start), 'hours').hours).toBe(24)
    const week = queryWindow('timeGridWeek', '2026-12-09T12:00:00+08:00')
    expect(DateTime.fromISO(week.end).diff(DateTime.fromISO(week.start), 'days').days).toBe(7)
    const month = queryWindow('dayGridMonth', '2026-12-09T12:00:00+08:00')
    expect(DateTime.fromISO(month.end).diff(DateTime.fromISO(month.start), 'days').days).toBe(42)
  })
})

const calls: { name: string; args: Record<string, unknown> }[] = []
let handler: (name: string, args: Record<string, unknown>) => unknown = name => (name === 'space_schedules' ? schedules : {})
const wrappers: ReturnType<typeof mount>[] = []

beforeEach(() => {
  localStorage.clear()
  schedules = baseSchedules.map(item => ({ ...item }))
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

function buttonByText(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find(button => button.text().includes(text))
}

describe('学习日程组件', () => {
  it('按可见时间窗查询，默认筛选全体，可切到第三位成员并记住', async () => {
    const wrapper = await mountCalendar()
    const list = calls.filter(call => call.name === 'space_schedules')
    expect(list).toHaveLength(1)
    expect(typeof list[0].args.p_start).toBe('string')
    expect(typeof list[0].args.p_end).toBe('string')
    const buttons = wrapper.findAll('.filter button')
    expect(buttons.map(button => button.text())).toEqual(['全体', '小玲', '小陈', '小周'])
    expect(buttons[0].classes()).toContain('selected')
    expect(optionsOf(wrapper).events).toHaveLength(4)
    await buttons[3].trigger('click')
    await flushPromises()
    expect(localStorage.getItem(filterStorageKey('s1'))).toBe('r3')
    expect(optionsOf(wrapper).events.map((event: { id: string }) => event.id)).toEqual(['sch3'])
  })

  it('日历中文、上海时区、可拖动且开始端可拉伸，今天按钮由工具栏提供', async () => {
    const wrapper = await mountCalendar()
    const options = optionsOf(wrapper)
    expect(options.timeZone).toBe('Asia/Shanghai')
    expect(options.locale).toEqual({ code: 'zh-cn' })
    expect(options.editable).toBe(true)
    expect(options.eventResizableFromStart).toBe(true)
    expect(options.buttonText.today).toBe('今天')
    expect(options.headerToolbar.right).toContain('dayGridMonth')
  })

  it('拖选一段范围立即保存一次：完整非整点范围、标题可空、归当前角色', async () => {
    const wrapper = await mountCalendar()
    const options = optionsOf(wrapper)
    // 需要真的拖出距离才触发 select，一次点击不会既 select 又 dateClick 两次写入。
    expect(options.selectMinDistance).toBeGreaterThan(0)
    expect((wrapper.find('.owner select').element as HTMLSelectElement).value).toBe('r1')
    expect(wrapper.text()).not.toContain('新建日程')
    handler = name => (name === 'space_save_schedule'
      ? { id: 'new-1', title: '', starts_at: '2026-12-10T10:07:00+08:00', ends_at: '2026-12-10T11:23:00+08:00', member_id: 'r1', created_by: 'r1', version: 1, legacy_schedule_id: null }
      : schedules)
    options.select({ start: new Date('2026-12-10T10:07:00+08:00'), end: new Date('2026-12-10T11:23:00+08:00') })
    await flushPromises()
    const saves = calls.filter(call => call.name === 'space_save_schedule')
    expect(saves).toHaveLength(1)
    expect(saves[0].args.p_start).toBe('2026-12-10T10:07:00+08:00')
    expect(saves[0].args.p_end).toBe('2026-12-10T11:23:00+08:00')
    expect(saves[0].args.p_title).toBe('')
    expect(saves[0].args.p_member).toBe('r1')
    expect(saves[0].args.p_expected_version).toBeNull()
    expect(saves[0].args.p_id).toBe(saves[0].args.p_request_id)
    // 拖选直接落库，不经过表单
    expect(wrapper.find('form.schedule-form').exists()).toBe(false)
  })

  it('归属成员可选第三位成员，拖选写入该成员', async () => {
    const wrapper = await mountCalendar()
    await wrapper.find('.owner select').setValue('r3')
    handler = name => (name === 'space_save_schedule'
      ? { id: 'new-3', title: '', starts_at: '2026-12-11T08:05:00+08:00', ends_at: '2026-12-11T08:35:00+08:00', member_id: 'r3', created_by: 'r1', version: 1, legacy_schedule_id: null }
      : schedules)
    optionsOf(wrapper).select({ start: new Date('2026-12-11T08:05:00+08:00'), end: new Date('2026-12-11T08:35:00+08:00') })
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_member).toBe('r3')
    expect(save?.args.p_role).toBe('r1')
    expect(save?.args.p_start).toBe('2026-12-11T08:05:00+08:00')
  })

  it('两次点刻度：先开始再结束，更新的始终是同一条记录', async () => {
    const wrapper = await mountCalendar()
    let live: Schedule[] = []
    handler = (name, args) => {
      if (name === 'space_schedules') return live
      if (name !== 'space_save_schedule') return {}
      live = [{ id: String(args.p_id), title: '', starts_at: String(args.p_start), ends_at: null,
        member_id: String(args.p_member), created_by: 'r1', version: 1, legacy_schedule_id: null }]
      return live[0]
    }
    optionsOf(wrapper).dateClick({ date: new Date('2026-12-09T09:03:00+08:00') })
    await flushPromises()
    let saves = calls.filter(call => call.name === 'space_save_schedule')
    expect(saves).toHaveLength(1)
    expect(saves[0].args.p_end).toBeNull()
    expect(saves[0].args.p_start).toBe('2026-12-09T09:03:00+08:00')
    expect(saves[0].args.p_member).toBe('r1')
    expect(saves[0].args.p_title).toBe('')
    // 刻度开始后立刻能在日历上看到这条进行中的记录
    expect(optionsOf(wrapper).events.map((event: { id: string }) => event.id)).toEqual([String(saves[0].args.p_id)])

    optionsOf(wrapper).dateClick({ date: new Date('2026-12-09T09:41:00+08:00') })
    await flushPromises()
    saves = calls.filter(call => call.name === 'space_save_schedule')
    expect(saves).toHaveLength(2)
    expect(saves[1].args.p_id).toBe(saves[0].args.p_id)
    expect(saves[1].args.p_expected_version).toBe(1)
    expect(saves[1].args.p_start).toBe('2026-12-09T09:03:00+08:00')
    expect(saves[1].args.p_end).toBe('2026-12-09T09:41:00+08:00')
    expect(saves[1].args.p_member).toBe('r1')
  })

  it('刷新后仍能找回进行中，并按刻度结束同一条', async () => {
    const wrapper = await mountCalendar()
    expect(optionsOf(wrapper).events.map((event: { id: string }) => event.id)).toContain('run1')
    await wrapper.find('.owner select').setValue('r2')
    handler = name => (name === 'space_save_schedule'
      ? { ...schedules[3], ends_at: '2026-12-09T21:43:00+08:00', version: 4 }
      : schedules)
    optionsOf(wrapper).dateClick({ date: new Date('2026-12-09T21:43:00+08:00') })
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_id).toBe('run1')
    expect(save?.args.p_expected_version).toBe(3)
    expect(save?.args.p_start).toBe('2026-12-09T21:00:00+08:00')
    expect(save?.args.p_end).toBe('2026-12-09T21:43:00+08:00')
    expect(save?.args.p_member).toBe('r2')
  })

  it('同一次忙碌期间不重复提交', async () => {
    const wrapper = await mountCalendar()
    const options = optionsOf(wrapper)
    handler = name => (name === 'space_save_schedule' ? new Promise(() => {}) : schedules)
    options.select({ start: new Date('2026-12-10T10:00:00+08:00'), end: new Date('2026-12-10T10:30:00+08:00') })
    options.select({ start: new Date('2026-12-10T10:00:00+08:00'), end: new Date('2026-12-10T10:30:00+08:00') })
    options.dateClick({ date: new Date('2026-12-10T10:00:00+08:00') })
    await flushPromises()
    expect(calls.filter(call => call.name === 'space_save_schedule')).toHaveLength(1)
    expect(wrapper.emitted('busy')?.at(-1)).toEqual([true])
  })

  it('范围非法与结束早于开始都拒绝，绝不新建覆盖', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).select({ start: new Date('2026-12-10T10:00:00+08:00'), end: new Date('2026-12-10T10:00:00+08:00') })
    await flushPromises()
    expect(wrapper.find('.error').text()).toContain('结束时间必须晚于开始时间')
    expect(calls.some(call => call.name === 'space_save_schedule')).toBe(false)

    // 已有进行中：点到开始时间之前的刻度不能当作结束，也不能新建一条
    await wrapper.find('.owner select').setValue('r2')
    optionsOf(wrapper).dateClick({ date: new Date('2026-12-09T20:30:00+08:00') })
    await flushPromises()
    expect(wrapper.find('.error').text()).toContain('不会新建记录')
    expect(calls.some(call => call.name === 'space_save_schedule')).toBe(false)
    expect(wrapper.find('form.schedule-form').exists()).toBe(false)
  })

  it('「开始记录」按归属成员立即保存一条进行中的记录', async () => {
    const wrapper = await mountCalendar()
    await wrapper.find('.owner select').setValue('r3')
    handler = name => (name === 'space_save_schedule'
      ? { id: 'run-new', title: '', starts_at: '2026-12-09T22:00:00+08:00', ends_at: null, member_id: 'r3', created_by: 'r1', version: 1, legacy_schedule_id: null }
      : schedules)
    await buttonByText(wrapper, '开始记录')?.trigger('click')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_end).toBeNull()
    expect(save?.args.p_member).toBe('r3')
    expect(save?.args.p_role).toBe('r1')
    expect(save?.args.p_title).toBe('')
    expect(save?.args.p_id).toBe(save?.args.p_request_id)
    expect(wrapper.find('.notice').text()).toContain('已开始记录')
  })

  it('同一成员已有进行中时第二次开始被拒，错误原样展示且不覆盖原记录', async () => {
    const wrapper = await mountCalendar()
    handler = name => (name === 'space_save_schedule'
      ? { reject: Object.assign(new Error('ALREADY_RUNNING: 该成员已有进行中的记录，请先结束'), { uncertain: false }) }
      : schedules)
    await buttonByText(wrapper, '开始记录')?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.error').text()).toContain('ALREADY_RUNNING')
    const loads = calls.filter(call => call.name === 'space_schedules')
    expect(loads).toHaveLength(2)
    expect(optionsOf(wrapper).events.map((event: { id: string }) => event.id)).toContain('run1')
  })
  it('点进行中的记录可「结束记录」：沿用同一条 id 与版本', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T21:30:00+08:00'))
    try {
      const wrapper = await mountCalendar()
      optionsOf(wrapper).eventClick({ event: { id: 'run1' } })
      await flushPromises()
      expect(wrapper.find('.notice').text()).toContain('进行中')
      handler = name => (name === 'space_save_schedule'
        ? { ...schedules[3], ends_at: '2026-12-09T21:30:00+08:00', version: 4 }
        : schedules)
      await buttonByText(wrapper, '结束记录')?.trigger('click')
      await flushPromises()
      const save = calls.find(call => call.name === 'space_save_schedule')
      expect(save?.args.p_id).toBe('run1')
      expect(save?.args.p_expected_version).toBe(3)
      expect(save?.args.p_member).toBe('r2')
      expect(save?.args.p_start).toBe('2026-12-09T21:00:00+08:00')
      expect(save?.args.p_end).toBe('2026-12-09T21:30:00+08:00')
      expect(wrapper.find('form.schedule-form').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('点事件表单能改归属成员与开始时间，沿用服务端版本', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).eventClick({ event: { id: 'sch3' } })
    await flushPromises()
    const form = wrapper.find('form.schedule-form')
    expect((form.findAll('input')[0].element as HTMLInputElement).value).toBe('小周默写')
    await form.find('select').setValue('r1')
    await form.findAll('input')[1].setValue('2026-12-09T19:50')
    handler = name => (name === 'space_save_schedule' ? { ...schedules[2], member_id: 'r1', version: 6 } : schedules)
    await form.trigger('submit')
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_id).toBe('sch3')
    expect(save?.args.p_expected_version).toBe(5)
    expect(save?.args.p_member).toBe('r1')
    expect(save?.args.p_start).toBe('2026-12-09T19:50:00+08:00')
  })

  it('任何角色都能删除任一成员的记录，仍走版本检查', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).eventClick({ event: { id: 'sch2' } })
    await flushPromises()
    handler = name => (name === 'space_delete_schedule' ? { deleted: true } : schedules)
    await wrapper.find('form.schedule-form .secondary').trigger('click')
    await flushPromises()
    const remove = calls.find(call => call.name === 'space_delete_schedule')
    expect(remove?.args.p_id).toBe('sch2')
    expect(remove?.args.p_expected_version).toBe(1)
    expect(remove?.args.p_role).toBe('r1')
    expect(wrapper.find('.notice').text()).toContain('已删除')
  })

  it('拖动他人记录也允许，归属成员保持不变', async () => {
    const wrapper = await mountCalendar()
    const revert = vi.fn()
    handler = name => (name === 'space_save_schedule' ? { ...schedules[1], starts_at: '2026-12-09T07:30:00+08:00', version: 2 } : schedules)
    optionsOf(wrapper).eventDrop({
      event: { id: 'sch2', start: new Date('2026-12-09T07:30:00+08:00'), end: new Date('2026-12-09T08:30:00+08:00') },
      revert,
    })
    await flushPromises()
    expect(revert).not.toHaveBeenCalled()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_member).toBe('r2')
    expect(save?.args.p_expected_version).toBe(1)
    expect(save?.args.p_start).toBe('2026-12-09T07:30:00+08:00')
  })

  it('拖动进行中的记录只移动开始，不会擅自补结束时间', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).eventDrop({
      event: { id: 'run1', start: new Date('2026-12-09T21:20:00+08:00'), end: new Date('2026-12-09T21:35:00+08:00') },
      revert: vi.fn(),
    })
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_id).toBe('run1')
    expect(save?.args.p_end).toBeNull()
    expect(save?.args.p_start).toBe('2026-12-09T21:20:00+08:00')
  })

  it('开始端拉伸改开始时间；进行中的记录拉伸被拦下', async () => {
    const wrapper = await mountCalendar()
    optionsOf(wrapper).eventResize({
      event: { id: 'sch1', start: new Date('2026-12-08T18:45:00+08:00'), end: new Date('2026-12-08T19:30:00+08:00') },
      revert: vi.fn(),
    })
    await flushPromises()
    const save = calls.find(call => call.name === 'space_save_schedule')
    expect(save?.args.p_start).toBe('2026-12-08T18:45:00+08:00')
    expect(save?.args.p_end).toBe('2026-12-08T19:30:00+08:00')

    const revert = vi.fn()
    calls.length = 0
    optionsOf(wrapper).eventResize({
      event: { id: 'run1', start: new Date('2026-12-09T21:10:00+08:00'), end: new Date('2026-12-09T21:40:00+08:00') },
      revert,
    })
    await flushPromises()
    expect(revert).toHaveBeenCalled()
    expect(wrapper.find('.error').text()).toContain('结束记录')
    expect(calls.some(call => call.name === 'space_save_schedule')).toBe(false)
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
    await buttonByText(wrapper, '用原请求重试')?.trigger('click')
    await flushPromises()
    const saves = calls.filter(call => call.name === 'space_save_schedule')
    expect(saves).toHaveLength(2)
    expect(saves[1].args).toEqual(saves[0].args)
    expect(first?.args.p_expected_version).toBe(2)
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
    await buttonByText(wrapper, '用原请求重试删除')?.trigger('click')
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
    pending[1]([{ id: 'new-window', title: '新窗口', starts_at: '2026-12-20T09:00:00+08:00', ends_at: '2026-12-20T10:00:00+08:00', member_id: 'r1', created_by: 'r1', version: 1, legacy_schedule_id: null }])
    await flushPromises()
    pending[0]([{ id: 'old-window', title: '旧窗口', starts_at: '2026-12-08T09:00:00+08:00', ends_at: '2026-12-08T10:00:00+08:00', member_id: 'r1', created_by: 'r1', version: 1, legacy_schedule_id: null }])
    await flushPromises()
    expect(optionsOf(wrapper).events.map((event: { id: string }) => event.id)).toEqual(['new-window'])
  })
})

it('时长从实际起止计算，支持跨日和秒，不为进行中伪造完成时长', () => {
  expect(durationLabel('2026-12-04T19:43:00+08:00', '2026-12-04T20:08:00+08:00')).toBe('25 分钟')
  expect(durationLabel('2026-12-04T23:50:00+08:00', '2026-12-05T00:15:00+08:00')).toBe('25 分钟')
  expect(durationLabel('2026-12-04T19:43:00+08:00', '2026-12-04T19:44:30+08:00')).toBe('1 分 30 秒')
  expect(durationLabel('2026-12-04T19:43:00+08:00', null)).toBe('')
})

it('月视图采用实际网格起止，前导日期在上月时不漏查末尾', async () => {
  const wrapper = await mountCalendar()
  optionsOf(wrapper).datesSet({ view: { type: 'dayGridMonth' }, startStr: '2026-11-30T00:00:00+08:00', endStr: '2027-01-11T00:00:00+08:00' })
  await flushPromises()
  const last = calls.filter(call => call.name === 'space_schedules').at(-1)!
  expect(last.args).toEqual({ p_space: 's1', p_start: '2026-11-30T00:00:00+08:00', p_end: '2027-01-11T00:00:00+08:00' })
})