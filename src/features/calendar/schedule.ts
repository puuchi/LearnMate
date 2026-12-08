// 时间记录子模块的纯逻辑：视图默认值、成员筛选、时间窗、表单校验、RPC 负载。
// 每条记录只归一位成员，ends_at 为空表示进行中；权限、版本与「每人最多一条进行中」由服务端 RPC 校验。
import { DateTime } from 'luxon'
import type { RpcArgs, Schedule } from '../../lib/types'

export const TIME_ZONE = 'Asia/Shanghai'
/** 进行中的记录没有结束时间，日历上先按一个可见的最小块渲染。 */
export const RUNNING_BLOCK_MINUTES = 15

export interface RoleLike {
  id: string
  nickname: string
  color?: string
}

/** 'all' 表示全体成员（默认），否则是某位成员的 id。 */
export const ALL_MEMBERS = 'all'
export type Filter = string

export interface ScheduleForm {
  id: string | null
  title: string
  start: string
  /** 空串表示进行中，之后用「结束记录」补结束时间。 */
  end: string
  member_id: string
  version: number | null
}

export type SchedulePayload = RpcArgs<'space_save_schedule'>

export function filterStorageKey(spaceId: string): string {
  return `duo-study:calendar-filter:${spaceId}`
}

/** 默认全体成员；旧版本的「我/搭档/两人」取值或已不在空间里的成员一律退回全体。 */
export function readFilter(spaceId: string, memberIds: string[], storage?: Storage | null): Filter {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(filterStorageKey(spaceId))
    if (raw === ALL_MEMBERS) return ALL_MEMBERS
    if (raw && memberIds.includes(raw)) return raw
  } catch {
    // 隐私模式下 localStorage 不可用，退回默认筛选。
  }
  return ALL_MEMBERS
}

export function writeFilter(spaceId: string, filter: Filter, storage?: Storage | null): void {
  try {
    ;(storage ?? globalThis.localStorage)?.setItem(filterStorageKey(spaceId), filter)
  } catch {
    // 存储不可用时只影响下次默认值。
  }
}

/** 所有设备默认整周；刻度和成员列布局由后续前端设计处理。 */
export function defaultView(_viewportWidth: number): 'timeGridWeek' {
  return 'timeGridWeek'
}

export function isMobile(viewportWidth: number): boolean {
  return viewportWidth <= 760
}

/** 默认显示全体成员；选某位成员时只看这位成员的记录（各成员时间可重叠）。 */
export function visibleSchedules(schedules: Schedule[], filter: Filter): Schedule[] {
  if (!filter || filter === ALL_MEMBERS) return schedules.slice()
  return schedules.filter(item => item.member_id === filter)
}

/** 文字标签写归属成员昵称，不只靠颜色区分。 */
export function memberLabel(memberId: string, members: RoleLike[]): string {
  return members.find(member => member.id === memberId)?.nickname ?? '未指定成员'
}

/** 空间内任意角色都能代记、编辑、删除任一成员的记录；服务端按空间边界校验。 */
export function canEdit(roleId: string): boolean {
  return Boolean(roleId)
}

export function isRunning(schedule: Schedule): boolean {
  return schedule.ends_at === null
}

/** 进行中的记录按最小块渲染，保证先开始就能在日历上看到。 */
export function eventEndsAt(schedule: Schedule): string {
  if (schedule.ends_at) return schedule.ends_at
  const start = DateTime.fromISO(schedule.starts_at, { zone: TIME_ZONE }).setZone(TIME_ZONE)
  if (!start.isValid) return schedule.starts_at
  return start.plus({ minutes: RUNNING_BLOCK_MINUTES }).toISO() ?? schedule.starts_at
}

export function formatRange(startsAt: string, endsAt: string | null): string {
  const start = DateTime.fromISO(startsAt, { zone: TIME_ZONE }).setZone(TIME_ZONE).setLocale('zh-CN')
  if (!start.isValid) return ''
  const head = start.toFormat('M月d日（ccc）HH:mm')
  if (!endsAt) return `${head}–进行中`
  const end = DateTime.fromISO(endsAt, { zone: TIME_ZONE }).setZone(TIME_ZONE).setLocale('zh-CN')
  if (!end.isValid) return `${head}–进行中`
  return start.hasSame(end, 'day')
    ? `${head}–${end.toFormat('HH:mm')}`
    : `${head}–${end.toFormat('M月d日（ccc）HH:mm')}`
}

/** 只由真实起止计算，不另存可漂移的时长字段。 */
export function durationLabel(startsAt: string, endsAt: string | null): string {
  if (!endsAt) return ''
  const start = DateTime.fromISO(startsAt, { zone: TIME_ZONE })
  const end = DateTime.fromISO(endsAt, { zone: TIME_ZONE })
  if (!start.isValid || !end.isValid) return ''
  const seconds = Math.round((end.toMillis() - start.toMillis()) / 1000)
  if (seconds <= 0) return ''
  if (seconds < 60) return `${seconds} 秒`
  return seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

/** 日历事件文字：标题（可空）+ 归属成员 + 时间，不只靠颜色区分。 */
export function eventLabel(schedule: Schedule, members: RoleLike[]): string {
  const title = schedule.title.trim() || '未命名记录'
  const duration = durationLabel(schedule.starts_at, schedule.ends_at)
  return `${title} · ${memberLabel(schedule.member_id, members)} · ${formatRange(schedule.starts_at, schedule.ends_at)}${duration ? ` · ${duration}` : ''}`
}

function toInput(iso: string): string {
  const value = DateTime.fromISO(iso, { zone: TIME_ZONE }).setZone(TIME_ZONE)
  return value.isValid ? value.toFormat(value.second || value.millisecond ? "yyyy-LL-dd'T'HH:mm:ss.SSS" : "yyyy-LL-dd'T'HH:mm") : ''
}

function dateInput(date: Date): string {
  const value = DateTime.fromJSDate(date, { zone: TIME_ZONE }).setZone(TIME_ZONE).set({ second: 0, millisecond: 0 })
  return value.toFormat("yyyy-LL-dd'T'HH:mm")
}

export function toForm(schedule: Schedule): ScheduleForm {
  return {
    id: schedule.id,
    title: schedule.title,
    start: toInput(schedule.starts_at),
    end: schedule.ends_at ? toInput(schedule.ends_at) : '',
    member_id: schedule.member_id,
    version: schedule.version,
  }
}

/** 拖选一段范围：标题可空，起止用拖出来的完整范围（不按整点/半点取整）。 */
export function rangeForm(start: Date, end: Date, memberId: string): ScheduleForm {
  return { id: null, title: '', start: dateInput(start), end: dateInput(end), member_id: memberId, version: null }
}

/** 「开始记录」：标题可空、结束留空，先立即保存，刷新后仍能看到进行中。 */
export function startForm(date: Date, memberId: string): ScheduleForm {
  return { id: null, title: '', start: dateInput(date), end: '', member_id: memberId, version: null }
}

/** 「结束记录」：更新同一条记录的结束时间，不动开始时间。 */
export function finishForm(schedule: Schedule, date: Date): ScheduleForm {
  return { ...toForm(schedule), end: dateInput(date) }
}

/** 表单校验：本地先拦明显错误，服务端仍会复核权限、版本与进行中唯一性。 */
export function validateForm(form: ScheduleForm): string {
  if (!form.member_id) return '请选择归属成员。'
  if (!form.start) return '请填写有效的开始时间。'
  const start = DateTime.fromISO(form.start, { zone: TIME_ZONE })
  if (!start.isValid) return '请填写有效的开始时间。'
  if (form.title.trim().length > 200) return '标题最多 200 字。'
  if (form.end) {
    const end = DateTime.fromISO(form.end, { zone: TIME_ZONE })
    if (!end.isValid) return '请填写有效的结束时间。'
    if (end.toMillis() <= start.toMillis()) return '结束时间必须晚于开始时间。'
  }
  return ''
}

export function toPayload(spaceId: string, roleId: string, form: ScheduleForm, requestId: string): SchedulePayload {
  const start = DateTime.fromISO(form.start, { zone: TIME_ZONE })
  const end = form.end ? DateTime.fromISO(form.end, { zone: TIME_ZONE }) : null
  return {
    p_space: spaceId,
    p_role: roleId,
    p_id: form.id ?? requestId,
    p_title: form.title.trim(),
    p_start: start.toISO({ suppressMilliseconds: start.millisecond === 0, includeOffset: true }) ?? '',
    p_end: end ? end.toISO({ suppressMilliseconds: end.millisecond === 0, includeOffset: true }) ?? null : null,
    p_member: form.member_id,
    p_expected_version: form.version,
    p_request_id: requestId,
  }
}

/** 拖动/拉伸后的时间直接复用同一保存入口，版本检查失败就恢复原位。 */
export function dragForm(schedule: Schedule, startsAt: string, endsAt: string | null): ScheduleForm {
  return {
    id: schedule.id,
    title: schedule.title,
    start: toInput(startsAt),
    end: endsAt ? toInput(endsAt) : '',
    member_id: schedule.member_id,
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
  extendedProps: { label: string; member_id: string; running: boolean }
}

export function toEvents(schedules: Schedule[], members: RoleLike[], roleId: string): CalendarEvent[] {
  return schedules.map(schedule => ({
    id: schedule.id,
    title: eventLabel(schedule, members),
    start: schedule.starts_at,
    end: eventEndsAt(schedule),
    editable: canEdit(roleId),
    extendedProps: {
      label: memberLabel(schedule.member_id, members),
      member_id: schedule.member_id,
      running: isRunning(schedule),
    },
  }))
}