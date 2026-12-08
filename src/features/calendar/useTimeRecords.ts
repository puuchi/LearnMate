import { computed, onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import { DateTime } from 'luxon'
import type { Member, RpcArgs, Schedule, Space } from '../../lib/types'
import { errorMessage, rpc } from '../../lib/supabase'
import { useWriteRequest } from '../../lib/useWriteRequest'
import { RUNNING_BLOCK_MINUTES, TIME_ZONE, durationLabel, finishForm, queryWindow, rangeForm, startForm, toForm, toPayload, validateForm, type ScheduleForm } from './schedule'

type HistoryEntry = { before: Schedule | null; after: Schedule | null; deleteRequestId?: string }
const sessionHistories = new Map<string, Ref<HistoryEntry[]>>()
type Command = ({ kind: 'save'; payload: RpcArgs<'space_save_schedule'>; before: Schedule | null } | { kind: 'delete'; payload: RpcArgs<'space_delete_schedule'>; before: Schedule } | { kind: 'restore'; payload: RpcArgs<'space_restore_deleted_schedule'> }) & { undo?: HistoryEntry }
export function useTimeRecords(props: { space: Space; role: Member; active: boolean }, emit: (event: 'busy', value: boolean) => void) {
  const anchor = ref(DateTime.now().setZone(TIME_ZONE).startOf('week').toISODate()!)
  const records = ref<Schedule[]>([]), loading = ref(false), error = ref(''), notice = ref('')
  const form = ref<ScheduleForm | null>(null), confirmDelete = ref(false), confirmCrossDay = ref(false)
  const isDay = ref(false), selectedDay = ref(DateTime.now().setZone(TIME_ZONE).toISODate()!)
  const undoHistory = sessionHistories.get(props.space.id) ?? ref<HistoryEntry[]>([])
  sessionHistories.set(props.space.id, undoHistory)
  const undoNotice = ref(false)
  let undoNoticeTimer: ReturnType<typeof setTimeout> | undefined
  let alive = true, revision = 0
  const runningRecords = computed(() => records.value.filter(record => record.ends_at === null))
  const week = computed(() => DateTime.fromISO(anchor.value, { zone: TIME_ZONE }).startOf('week'))
  const days = computed(() => Array.from({ length: 7 }, (_, i) => week.value.plus({ days: i })))
  const displayedDays = computed(() => isDay.value ? days.value.filter(day => day.toISODate() === selectedDay.value) : days.value)
  const windowRange = computed(() => queryWindow('timeGridWeek', week.value.toISO()!))
  async function load() {
    const token = ++revision, range = windowRange.value; loading.value = true
    try {
      const data = await rpc('space_schedules', { p_space: props.space.id, p_start: range.start, p_end: range.end })
      if (alive && token === revision) records.value = data
    } catch (cause) { if (alive && token === revision) error.value = errorMessage(cause) }
    finally { if (alive && token === revision) loading.value = false }
  }
  const write = useWriteRequest<Command, Schedule | null>({
    async execute(command) { if (command.kind === 'save') return await rpc('space_save_schedule', command.payload); if (command.kind === 'restore') return await rpc('space_restore_deleted_schedule', command.payload); await rpc('space_delete_schedule', command.payload); return null },
    onAttempt() { error.value = ''; notice.value = ''; undoNotice.value = false; clearTimeout(undoNoticeTimer) },
    async onSuccess(command, saved) {
      if (command.undo) {
        const undone = undoHistory.value.pop()
        if (undone?.before && saved) {
          const earlier = [...undoHistory.value].reverse().find(entry => entry.after?.id === saved.id && entry.after.version === undone.before!.version)
          if (earlier?.after) earlier.after = { ...earlier.after, version: saved.version }
        }
        notice.value = '已撤销'; undoNotice.value = true
        undoNoticeTimer = setTimeout(() => { undoNotice.value = false }, 2500)
      } else if (command.kind === 'save' && saved) {
        undoHistory.value.push({ before: command.before, after: { ...saved } })
      } else if (command.kind === 'delete') {
        undoHistory.value.push({ before: command.before, after: null, deleteRequestId: command.payload.p_request_id })
      }
      if ((command.kind === 'save' || command.kind === 'restore') && saved) {
        const i = records.value.findIndex(r => r.id === saved.id)
        if (i < 0) records.value.push(saved); else records.value[i] = saved
        if (!command.undo) notice.value = saved.ends_at ? '已保存' : '记录进行中'
      } else if (command.kind === 'delete') { records.value = records.value.filter(r => r.id !== command.payload.p_id); if (!command.undo) notice.value = '已删除' }
      form.value = null; confirmDelete.value = false; confirmCrossDay.value = false; await load()
    },
    async onRejected(_command, cause) { const text = errorMessage(cause); error.value = /ALREADY_RUNNING/.test(text) ? '这位成员已有进行中的记录，请先结束它。' : text; await load() },
    onUncertain() { error.value = '暂时无法确认保存结果，请重试原操作。' },
    onEffectError(cause) { error.value = '操作已完成，但刷新失败：' + errorMessage(cause) },
  })
  watch(write.locked, value => emit('busy', value), { flush: 'sync', immediate: true })
  watch(anchor, () => { error.value = ''; void load() })
  watch(() => props.active, value => { if (value && !write.locked.value) void load() })
  function shiftWeek(n: number) { if (write.locked.value) return; const selected = DateTime.fromISO(selectedDay.value, { zone: TIME_ZONE }).plus(isDay.value ? { days: n } : { weeks: n }); selectedDay.value = selected.toISODate()!; anchor.value = (isDay.value ? selected : week.value.plus({ weeks: n })).startOf('week').toISODate()! }
  function goToday() { if (write.locked.value) return; const now = DateTime.now().setZone(TIME_ZONE); selectedDay.value = now.toISODate()!; anchor.value = now.startOf('week').toISODate()!; void load() }
  function instant(day: string, minute: number) { return DateTime.fromISO(day, { zone: TIME_ZONE }).startOf('day').plus({ minutes: minute }).toJSDate() }
  function save(snapshot: ScheduleForm) {
    if (write.locked.value) return
    const validation = validateForm(snapshot)
    if (validation) { error.value = validation; return }
    const before = snapshot.id ? records.value.find(record => record.id === snapshot.id) : undefined
    if (snapshot.id && !before) { error.value = '记录已变化，请重新读取后再操作。'; return }
    void write.start({ kind: 'save', before: before ? { ...before } : null, payload: toPayload(props.space.id, props.role.id, snapshot, crypto.randomUUID()) })
  }
  function recordRange(day: string, member: string, from: number, to: number) { save(rangeForm(instant(day, from), instant(day, to), member)) }
  function markSlot(day: string, member: string, minute: number) {
    if (write.locked.value) return
    const running = records.value.find(r => r.member_id === member && !r.ends_at)
    const when = instant(day, minute)
    if (running) {
      const snapshot = finishForm(running, when)
      const validation = validateForm(snapshot)
      if (validation) { error.value = validation; return }
      const start = DateTime.fromISO(running.starts_at).setZone(TIME_ZONE)
      const end = DateTime.fromJSDate(when).setZone(TIME_ZONE)
      if (!start.hasSame(end, 'day')) { form.value = snapshot; confirmCrossDay.value = true; confirmDelete.value = false; error.value = ''; return }
      save(snapshot)
    } else save(startForm(when, member))
  }
  function openRecord(record: Schedule) { if (!write.locked.value) { form.value = toForm(record); confirmDelete.value = false; confirmCrossDay.value = false; error.value = '' } }
  function openNew() {
    if (write.locked.value) return
    const now = DateTime.now().setZone(TIME_ZONE).set({ second: 0, millisecond: 0 })
    form.value = rangeForm(now.toJSDate(), now.plus({ minutes: 30 }).toJSDate(), props.role.id); confirmDelete.value = false; confirmCrossDay.value = false; error.value = ''
  }
  function remove(record: Schedule) {
    if (write.locked.value) return
    void write.start({ kind: 'delete', before: { ...record }, payload: { p_space: props.space.id, p_role: props.role.id, p_id: record.id, p_expected_version: record.version, p_request_id: crypto.randomUUID() } })
  }
  function undo() {
    if (write.locked.value) return
    const entry = undoHistory.value.at(-1)
    if (!entry) return
    const request = crypto.randomUUID()
    if (entry.after && !entry.before) {
      void write.start({ kind: 'delete', before: { ...entry.after }, undo: entry, payload: { p_space: props.space.id, p_role: props.role.id, p_id: entry.after.id, p_expected_version: entry.after.version, p_request_id: request } })
    } else if (entry.before && entry.after) {
      const previous = { ...toForm(entry.before), version: entry.after.version }
      void write.start({ kind: 'save', before: { ...entry.after }, undo: entry, payload: toPayload(props.space.id, props.role.id, previous, request) })
    } else if (entry.before && entry.deleteRequestId) {
      void write.start({ kind: 'restore', undo: entry, payload: { p_space: props.space.id, p_role: props.role.id, p_delete_request_id: entry.deleteRequestId, p_request_id: request } })
    }
  }
  function closeForm() { if (!write.locked.value) { form.value = null; confirmDelete.value = false; confirmCrossDay.value = false; error.value = '' } }
  function timeLabel(value: string) { return DateTime.fromISO(value, { zone: TIME_ZONE }).setZone(TIME_ZONE).toFormat('HH:mm') }
  function rangeLabel(record: Schedule) {
    const start = DateTime.fromISO(record.starts_at).setZone(TIME_ZONE)
    if (!record.ends_at) return start.toFormat('M/d HH:mm') + ' · 进行中'
    const end = DateTime.fromISO(record.ends_at).setZone(TIME_ZONE)
    return start.hasSame(end, 'day') ? `${start.toFormat('HH:mm')}–${end.toFormat('HH:mm')}` : `${start.toFormat('M/d HH:mm')}–${end.toFormat('M/d HH:mm')}`
  }
  function itemsFor(day: DateTime, member: string) {
    const start = day.startOf('day'), end = start.plus({ days: 1 })
    return records.value.filter(r => r.member_id === member && DateTime.fromISO(r.starts_at).toMillis() < end.toMillis() && (r.ends_at ? DateTime.fromISO(r.ends_at).toMillis() > start.toMillis() : DateTime.fromISO(r.starts_at).plus({ minutes: RUNNING_BLOCK_MINUTES }).toMillis() > start.toMillis()))
      .sort((a, b) => DateTime.fromISO(a.starts_at).toMillis() - DateTime.fromISO(b.starts_at).toMillis())
  }
  function eventStyle(record: Schedule, day: DateTime, hourHeight = 64) {
    const dayStart = day.startOf('day')
    const interval = (item: Schedule) => {
      const start = DateTime.fromISO(item.starts_at).setZone(TIME_ZONE)
      const end = item.ends_at ? DateTime.fromISO(item.ends_at).setZone(TIME_ZONE) : start.plus({ minutes: RUNNING_BLOCK_MINUTES })
      return { start: Math.max(0, start.diff(dayStart, 'minutes').minutes), end: Math.min(1440, end.diff(dayStart, 'minutes').minutes) }
    }
    const rows = itemsFor(day, record.member_id), positions = new Map<string, { track: number; columns: number }>()
    let tracks: number[] = [], group: { id: string; track: number }[] = [], endOfGroup = -1
    function finish() { for (const entry of group) positions.set(entry.id, { track: entry.track, columns: tracks.length }); tracks = []; group = []; endOfGroup = -1 }
    for (const item of rows) {
      const span = interval(item)
      if (span.start >= endOfGroup && group.length) finish()
      let track = tracks.findIndex(end => end <= span.start)
      if (track < 0) { track = tracks.length; tracks.push(span.end) } else tracks[track] = span.end
      group.push({ id: item.id, track }); endOfGroup = Math.max(endOfGroup, span.end)
    }
    finish()
    const span = interval(record), position = positions.get(record.id) ?? { track: 0, columns: 1 }
    return { top: `${span.start / 60 * hourHeight}px`, height: `${Math.max(record.ends_at ? 8 : 24, (span.end - span.start) / 60 * hourHeight)}px`, left: `calc(${position.track / position.columns * 100}% + 2px)`, right: 'auto', width: `calc(${100 / position.columns}% - 4px)` }
  }

  onMounted(() => { void load() })
  onUnmounted(() => { alive = false; revision++; clearTimeout(undoNoticeTimer); emit('busy', false) })
  return { undo, undoHistory, undoNotice, anchor, records, runningRecords, loading, error, notice, form, confirmDelete, confirmCrossDay, isDay, selectedDay, week, days, displayedDays, write, shiftWeek, goToday, recordRange, markSlot, openRecord, openNew, save, remove, closeForm, timeLabel, rangeLabel, eventStyle, itemsFor, durationLabel, load }
}
