// 日程子模块的纯逻辑：视图默认值、角色筛选、时间窗、表单校验、RPC 负载。
// 只描述界面行为，权限与版本由服务端 RPC 校验。
import { DateTime } from 'luxon'

export const TIME_ZONE = 'Asia/Shanghai'

export interface Schedule {
  id: string
  title: string
  starts_at: string
  ends_at: string
  participant_ids: string[]
  created_by: string
  version: number
}

export interface RoleLike {
  id: string
  nickname: string
  color?: string
}

export type Filter = 'mine' | 'partner' | 'both'

export interface ScheduleForm {
  id: string | null
  title: string
  start: string
  end: string
  participants: string[]
  version: number | null
}

export interface SchedulePayload {
  p_space: string
  p_role: string
  p_id: string
  p_title: string
  p_start: string
  p_end: string
  p_participants: string[]
  p_expected_version: number | null
  p_request_id: string
}

export const FILTER_LABELS: Record<Filter, string> = { mine: '我', partner: '搭档', both: '两人' }
export const FILTER_OPTIONS: Filter[] = ['mine', 'partner', 'both']

export function filterStorageKey(spaceId: string): string {
  return `duo-study:calendar-filter:${spaceId}`
}

export function readFilter(spaceId: string, storage?: Storage | null): Filter {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(filterStorageKey(spaceId))
    if (raw === 'mine' || raw === 'partner' || raw === 'both') return raw
  } catch {
    // 隐私模式下 localStorage 不可用，退回默认筛选。
  }
  return 'mine'
}

export function writeFilter(spaceId: string, filter: Filter, storage?: Storage | null): void {
  try {
    ;(storage ?? globalThis.localStorage)?.setItem(filterStorageKey(spaceId), filter)
  } catch {
    // 存储不可用时只影响下次默认值。
  }
}

/** 手机默认日视图，桌面默认周视图。 */
export function defaultView(viewportWidth: number): 'timeGridDay' | 'timeGridWeek' {
  return viewportWidth <= 760 ? 'timeGridDay' : 'timeGridWeek'
}

export function isMobile(viewportWidth: number): boolean {
  return viewportWidth <= 760
}

export function partnerOf(members: RoleLike[], roleId: string): RoleLike | null {
  return members.find(member => member.id !== roleId) ?? null
}

/** 「两人」显示双方全部安排（含共同），不是只显示共同安排。 */
export function visibleSchedules(schedules: Schedule[], filter: Filter, roleId: string, partnerId: string | null): Schedule[] {
  if (filter === 'both') return schedules.slice()
  const target = filter === 'mine' ? roleId : partnerId
  if (!target) return filter === 'mine' ? schedules.filter(item => item.participant_ids.includes(roleId)) : []
  return schedules.filter(item => item.participant_ids.includes(target))
}

/** 文字标签：共同安排写「两人」，个人安排写真实角色昵称。 */
export function participantLabel(participantIds: string[], members: RoleLike[]): string {
  const names = members.filter(member => participantIds.includes(member.id)).map(member => member.nickname)
  if (names.length >= 2) return '两人'
  if (names.length === 1) return names[0]
  return '未指定角色'
}

/** 个人安排只有参与角色可改；共同安排双方都可改。服务端同样校验。 */
export function canEdit(schedule: Schedule, roleId: string): boolean {
  return schedule.participant_ids.includes(roleId)
}

export function formatRange(startsAt: string, endsAt: string): string {
  const start = DateTime.fromISO(startsAt, { zone: TIME_ZONE }).setZone(TIME_ZONE).setLocale('zh-CN')
  const end = DateTime.fromISO(endsAt, { zone: TIME_ZONE }).setZone(TIME_ZONE).setLocale('zh-CN')
  if (!start.isValid || !end.isValid) return ''
  const head = start.toFormat('M月d日（ccc）HH:mm')
  return start.hasSame(end, 'day')
    ? `${head}–${end.toFormat('HH:mm')}`
    : `${head}–${end.toFormat('M月d日（ccc）HH:mm')}`
}

/** 日历事件文字：标题 + 参与角色 + 时间，不只靠颜色区分。 */
export function eventLabel(schedule: Schedule, members: RoleLike[]): string {
  return `${schedule.title} · ${participantLabel(schedule.participant_ids, members)} · ${formatRange(schedule.starts_at, schedule.ends_at)}`
}

function toInput(iso: string): string {
  const value = DateTime.fromISO(iso, { zone: TIME_ZONE }).setZone(TIME_ZONE)
  return value.isValid ? value.toFormat("yyyy-LL-dd'T'HH:mm") : ''
}

export function toForm(schedule: Schedule): ScheduleForm {
  return {
    id: schedule.id,
    title: schedule.title,
    start: toInput(schedule.starts_at),
    end: toInput(schedule.ends_at),
    participants: schedule.participant_ids.slice(),
    version: schedule.version,
  }
}

export function blankForm(date: Date, roleId: string, minuteStep = 30): ScheduleForm {
  const base = DateTime.fromJSDate(date, { zone: TIME_ZONE }).setZone(TIME_ZONE).set({ second: 0, millisecond: 0 })
  const rounded = Math.ceil(base.minute / minuteStep) * minuteStep
  const start = rounded >= 60 ? base.startOf('hour').plus({ hours: 1 }) : base.set({ minute: rounded })
  return {
    id: null,
    title: '',
    start: start.toFormat("yyyy-LL-dd'T'HH:mm"),
    end: start.plus({ minutes: minuteStep }).toFormat("yyyy-LL-dd'T'HH:mm"),
    participants: [roleId],
    version: null,
  }
}

/** 表单校验：本地先拦明显错误，服务端仍会复核权限和版本。 */
export function validateForm(form: ScheduleForm, roleId: string, isNew: boolean): string {
  if (!form.title.trim()) return '请填写日程标题。'
  const start = DateTime.fromISO(form.start, { zone: TIME_ZONE })
  const end = DateTime.fromISO(form.end, { zone: TIME_ZONE })
  if (!start.isValid || !end.isValid) return '请填写有效的开始和结束时间。'
  if (end.toMillis() <= start.toMillis()) return '结束时间必须晚于开始时间。'
  if (!form.participants.length) return '请至少选择一个参与角色。'
  if (isNew && !form.participants.includes(roleId)) return '新建日程的参与角色必须包含当前角色。'
  return ''
}

export function toPayload(spaceId: string, roleId: string, form: ScheduleForm, requestId: string): SchedulePayload {
  const start = DateTime.fromISO(form.start, { zone: TIME_ZONE })
  const end = DateTime.fromISO(form.end, { zone: TIME_ZONE })
  return {
    p_space: spaceId,
    p_role: roleId,
    p_id: form.id ?? requestId,
    p_title: form.title.trim(),
    p_start: start.toISO({ suppressMilliseconds: true, includeOffset: true }) ?? '',
    p_end: end.toISO({ suppressMilliseconds: true, includeOffset: true }) ?? '',
    p_participants: form.participants.slice(),
    p_expected_version: form.version,
    p_request_id: requestId,
  }
}

/** 拖动/拉伸后的时间直接复用同一保存入口，版本检查失败就恢复原位。 */
export function dragForm(schedule: Schedule, startsAt: string, endsAt: string): ScheduleForm {
  return {
    id: schedule.id,
    title: schedule.title,
    start: toInput(startsAt),
    end: toInput(endsAt),
    participants: schedule.participant_ids.slice(),
    version: schedule.version,
  }
}

export interface Window {
  start: string
  end: string
}

/** 只查可见时间窗：日视图一天，周视图一周（周一起），月视图按 6 周网格。 */
export function queryWindow(view: 'timeGridDay' | 'timeGridWeek' | 'dayGridMonth', anchorISO: string): Window {
  const parsed = DateTime.fromISO(anchorISO, { zone: TIME_ZONE }).setZone(TIME_ZONE)
  const anchor = (parsed.isValid ? parsed : DateTime.now().setZone(TIME_ZONE)).startOf('day')
  if (view === 'timeGridDay') return { start: anchor.toISO() ?? '', end: anchor.plus({ days: 1 }).toISO() ?? '' }
  if (view === 'timeGridWeek') {
    const start = anchor.startOf('week')
    return { start: start.toISO() ?? '', end: start.plus({ days: 7 }).toISO() ?? '' }
  }
  const start = anchor.startOf('month').startOf('week')
  return { start: start.toISO() ?? '', end: start.plus({ days: 42 }).toISO() ?? '' }
}

export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string
  editable: boolean
  extendedProps: { label: string; participant_ids: string[] }
}

export function toEvents(schedules: Schedule[], members: RoleLike[], roleId: string): CalendarEvent[] {
  return schedules.map(schedule => ({
    id: schedule.id,
    title: eventLabel(schedule, members),
    start: schedule.starts_at,
    end: schedule.ends_at,
    editable: canEdit(schedule, roleId),
    extendedProps: {
      label: participantLabel(schedule.participant_ids, members),
      participant_ids: schedule.participant_ids.slice(),
    },
  }))
}