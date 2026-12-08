import { describe, expect, it } from 'vitest'
import { DateTime } from 'luxon'
import type { Schedule } from '../src/lib/types'
import { ALL_MEMBERS, canEdit, defaultView, durationLabel, eventEndsAt, filterStorageKey, finishForm, formatRange, isRunning, memberLabel, queryWindow, readFilter, startForm, toPayload, validateForm, visibleSchedules, writeFilter } from '../src/features/calendar/schedule'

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

it('时长从实际起止计算，支持跨日和秒，不为进行中伪造完成时长', () => {
  expect(durationLabel('2026-12-04T19:43:00+08:00', '2026-12-04T20:08:00+08:00')).toBe('25 分钟')
  expect(durationLabel('2026-12-04T23:50:00+08:00', '2026-12-05T00:15:00+08:00')).toBe('25 分钟')
  expect(durationLabel('2026-12-04T19:43:00+08:00', '2026-12-04T19:44:30+08:00')).toBe('1 分 30 秒')
  expect(durationLabel('2026-12-04T19:43:00+08:00', null)).toBe('')
})
