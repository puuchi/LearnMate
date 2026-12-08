<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { DateTime } from 'luxon'
import type { Member, Schedule, Space } from '../../lib/types'
import { dragForm, TIME_ZONE, toForm } from './schedule'
import { useTimeRecords } from './useTimeRecords'
import { wheelZoomDelta, zoomScrollTop } from './timeZoom'
import './time-records.css'
const props = defineProps<{ space: Space; role: Member; active: boolean }>()
const emit = defineEmits<{ busy: [value: boolean] }>()
const { undo, undoHistory, undoNotice, runningRecords, loading, error, form, confirmCrossDay, isDay, selectedDay, week, displayedDays, anchor, write, shiftWeek, goToday, recordRange, markSlot, save, remove, closeForm, timeLabel, rangeLabel, eventStyle, itemsFor, durationLabel, load } = useTimeRecords(props, (event, value) => emit(event, value))
const scroll = ref<HTMLElement | null>(null)
const TIME_GRID_EDGE = 8
const hourHeight = ref(64)
let manualZoom = false, observer: ResizeObserver | undefined
let pendingScroll: number | null = null
function fitOverview() {
  const el = scroll.value
  if (!el || el.clientHeight < 100) return
  const header = el.querySelector<HTMLElement>('.time-grid-head')?.offsetHeight ?? 70
  hourHeight.value = Math.max(16, Math.min(64, (el.clientHeight - header - 20) / 14))
  nextTick(() => { el.scrollTop = Math.max(0, 8 * hourHeight.value + TIME_GRID_EDGE - 8) })
}
function resetOverview() { pendingScroll = null; manualZoom = false; fitOverview() }
function zoomTo(nextHeight: number, anchorY?: number) {
  const el = scroll.value
  if (!el || write.locked.value || gesture.value) return
  const previous = hourHeight.value
  const next = Math.max(16, Math.min(192, nextHeight))
  if (next === previous) return
  manualZoom = true
  const header = el.querySelector<HTMLElement>('.time-grid-head')?.offsetHeight ?? 0
  const anchor = Math.max(header, Math.min(el.clientHeight, anchorY ?? (el.clientHeight + header) / 2))
  pendingScroll = zoomScrollTop(pendingScroll ?? el.scrollTop, anchor, header + TIME_GRID_EDGE, previous, next)
  hourHeight.value = next
  nextTick(() => { if (pendingScroll !== null) { el.scrollTop = pendingScroll; pendingScroll = null } })
}
function zoom(amount: number) { zoomTo(hourHeight.value + amount) }
function wheelZoom(event: WheelEvent) {
  if (!event.ctrlKey) return
  event.preventDefault()
  if (!event.deltaY || write.locked.value || gesture.value) return
  const el = scroll.value; if (!el) return
  const delta = wheelZoomDelta(event.deltaY, event.deltaMode)
  zoomTo(hourHeight.value * Math.exp(-delta * 0.004), event.clientY - el.getBoundingClientRect().top)
}
const editing = ref<{ id: string; day: string; title: string; record: Schedule } | null>(null)
function editRecord(record: Schedule, day: string) {
  if (write.locked.value) return
  editing.value = { id: record.id, day, title: record.title, record }
  nextTick(() => document.querySelector<HTMLInputElement>('.time-event-title-input')?.focus())
}
function finishEdit() {
  const current = editing.value
  if (!current) return
  editing.value = null
  if (current.title.trim() !== current.record.title.trim()) save({ ...toForm(current.record), title: current.title })
}
function deleteEditing() {
  const current = editing.value
  if (!current) return
  editing.value = null
  remove(current.record)
}
const highlightedRecord = ref('')
let highlightTimer: ReturnType<typeof setTimeout> | undefined
function showRunning(record: Schedule) {
  const day = DateTime.fromISO(record.starts_at).setZone(TIME_ZONE)
  selectedDay.value = day.toISODate()!
  anchor.value = day.startOf('week').toISODate()!
  detail.value = null
  highlightedRecord.value = record.id
  clearTimeout(highlightTimer)
  highlightTimer = setTimeout(() => { highlightedRecord.value = '' }, 3500)
  nextTick(() => {
    const el = scroll.value; if (!el) return
    el.scrollTop = Math.max(0, (day.hour + day.minute / 60 - 2) * hourHeight.value)
    const target = Array.from(el.querySelectorAll<HTMLElement>('[data-record-id]')).find(node => node.dataset.recordId === record.id)
    if (!target) return
    const box = target.getBoundingClientRect(), viewport = el.getBoundingClientRect()
    if (box.left < viewport.left + 62) el.scrollLeft += box.left - viewport.left - 70
    else if (box.right > viewport.right) el.scrollLeft += box.right - viewport.right + 8
  })
}

type Gesture = { id: number; day: string; member: string; from: number; to: number; startY: number; fine: boolean; fineBaseY: number; fineBaseMinute: number; normalOffset: number; kind: 'slot' | 'move' | 'start' | 'end'; record?: Schedule; lane: HTMLElement }
const gesture = ref<Gesture | null>(null)
const moved = ref(false)
function memberStyle(index: number) { const colors = [['#30695d','#e7f1ec'],['#526eaa','#eaf0fa'],['#a36b39','#f8eee1'],['#845d96','#f3eaf7']]; const color = colors[index % colors.length]!; return { '--member-color': color[0], '--member-bg': color[1] } }
function minuteAt(event: PointerEvent, lane: HTMLElement) { const box = lane.getBoundingClientRect(); return Math.max(0, Math.min(1440, Math.round((event.clientY - box.top) / box.height * 288) * 5)) }
function begin(event: PointerEvent, day: string, member: string, kind: Gesture['kind'] = 'slot', record?: Schedule) {
  if (write.locked.value || event.button !== 0 || event.pointerType === 'touch') return
  detail.value = null
  const lane = (event.currentTarget as HTMLElement).closest<HTMLElement>('.time-lane'); if (!lane) return
  const minute = minuteAt(event, lane); moved.value = false
  gesture.value = { id: event.pointerId, day, member, from: minute, to: minute, startY: event.clientY, fine: false, fineBaseY: event.clientY, fineBaseMinute: minute, normalOffset: 0, kind, record, lane }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
function move(event: PointerEvent) {
  const g = gesture.value; if (!g || g.id !== event.pointerId) return
  if (event.shiftKey) {
    if (!g.fine) { g.fine = true; g.fineBaseY = event.clientY; g.fineBaseMinute = g.to }
    g.to = Math.max(0, Math.min(1440, Math.round(g.fineBaseMinute + (event.clientY - g.fineBaseY) / 3)))
  } else {
    if (g.fine) g.normalOffset = g.to - minuteAt(event, g.lane)
    g.fine = false
    g.to = Math.max(0, Math.min(1440, minuteAt(event, g.lane) + g.normalOffset))
  }
  moved.value = moved.value || Math.abs(event.clientY - g.startY) >= 4
}
function previewRecord(record: Schedule, day: string): Schedule {
  const g = gesture.value
  if (!g || !moved.value || g.record?.id !== record.id || g.day !== day) return record
  const start = DateTime.fromISO(record.starts_at).setZone(TIME_ZONE)
  const finish = record.ends_at ? DateTime.fromISO(record.ends_at).setZone(TIME_ZONE) : null
  let delta = g.to - g.from
  if (finish && g.kind === 'start') delta = Math.min(delta, Math.floor(finish.diff(start, 'minutes').minutes) - 1)
  if (finish && g.kind === 'end') delta = Math.max(delta, 1 - Math.floor(finish.diff(start, 'minutes').minutes))
  const nextStart = g.kind === 'end' ? start : start.plus({ minutes: delta })
  const nextEnd = g.kind === 'start' ? finish : finish?.plus({ minutes: delta }) ?? null
  return { ...record, starts_at: nextStart.toISO()!, ends_at: nextEnd?.toISO() ?? null }
}
function timeText(value: number) { const minute = Math.max(0, Math.min(1440, Math.round(value))); return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}` }
function end(event: PointerEvent) {
  const g = gesture.value; if (!g || g.id !== event.pointerId) return
  move(event)
  const adjusted = g.record ? previewRecord(g.record, g.day) : null
  gesture.value = null; const to = g.to, delta = to - g.from
  if (g.kind === 'slot') { if (moved.value && delta !== 0) recordRange(g.day, g.member, Math.min(g.from, to), Math.max(g.from, to)); else if (!moved.value) markSlot(g.day, g.member, Math.min(to, 1435)); return }
  if (!g.record || !adjusted || !moved.value || delta === 0) { moved.value = true; return }
  save(dragForm(g.record, adjusted.starts_at, adjusted.ends_at))
}
function cancelGesture() { gesture.value = null }
function touchSlot(event: MouseEvent, day: string, member: string) {
  if (!(event instanceof PointerEvent) || event.pointerType !== 'touch' || event.target !== event.currentTarget || write.locked.value) return
  const lane = event.currentTarget as HTMLElement, box = lane.getBoundingClientRect(), minute = Math.max(0, Math.min(1435, Math.round((event.clientY - box.top) / box.height * 288) * 5))
  markSlot(day, member, minute)
}
function eventClick(record: Schedule, day: string, event: MouseEvent) { if (moved.value) { moved.value = false; return } if (event instanceof PointerEvent && event.pointerType === 'touch') editRecord(record, day) }
function handleUndoKey(event: KeyboardEvent) {
  if (!props.active || event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return
  const target = event.target
  if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
  if (gesture.value || !undoHistory.value.length || write.locked.value) return
  event.preventDefault(); undo()
}
function recordCompact(record: Schedule) {
  if (!record.ends_at) return false
  const minutes = DateTime.fromISO(record.ends_at).diff(DateTime.fromISO(record.starts_at), 'minutes').minutes
  return minutes / 60 * hourHeight.value < 34
}
function recordTiny(record: Schedule) {
  if (!record.ends_at) return false
  return DateTime.fromISO(record.ends_at).diff(DateTime.fromISO(record.starts_at), 'minutes').minutes / 60 * hourHeight.value < 14
}
type Detail = { record: Schedule; index: number; left: number; top: number }
const detail = ref<Detail | null>(null)
function showDetail(event: Event, record: Schedule, index: number) {
  if (gesture.value || editing.value) return
  const target = event.currentTarget as HTMLElement
  const content = target.querySelector<HTMLElement>('.time-event')
  if (!content) return
  // A compact block deliberately omits the time and duration. For larger blocks,
  // check the rendered content so a tooltip only appears when something is clipped.
  const clipped = recordCompact(record) || content.scrollHeight > content.clientHeight + 1 ||
    Array.from(content.children).some(child => {
      const element = child as HTMLElement
      return element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1
    })
  if (!clipped) { detail.value = null; return }
  const box = target.getBoundingClientRect()
  const width = Math.min(260, window.innerWidth - 16)
  const left = box.right + width + 8 <= window.innerWidth ? box.right + 8 : Math.max(8, box.left - width - 8)
  detail.value = { record, index, left, top: Math.max(8, Math.min(window.innerHeight - 92, box.top)) }
}
function hideDetail() { detail.value = null }
function runningMemberStyle(record: Schedule) { return memberStyle(Math.max(0, props.space.members.findIndex(member => member.id === record.member_id))) }
function recordDescription(record: Schedule, member: string) {
  return [record.title || '未命名', member, rangeLabel(record), durationLabel(record.starts_at, record.ends_at)].filter(Boolean).join(' · ')
}
function selectDay(day: string) { selectedDay.value = day; if (isDay.value) return; isDay.value = true }
onMounted(() => { window.addEventListener('keydown', handleUndoKey); nextTick(() => { fitOverview(); if (scroll.value && typeof ResizeObserver !== 'undefined') { observer = new ResizeObserver(() => { if (!manualZoom) fitOverview() }); observer.observe(scroll.value) } }) })
watch(() => props.active, active => { if (active && !manualZoom) nextTick(fitOverview) })
onUnmounted(() => { observer?.disconnect(); clearTimeout(highlightTimer); window.removeEventListener('keydown', handleUndoKey) })
</script>
<template>
  <section class="time-page" aria-label="时间记录">
    <header class="time-toolbar"><div class="time-title"><h1>日程</h1></div><span v-if="undoNotice" class="time-undo-notice" role="status">已撤销</span><div v-if="runningRecords.length" class="time-running-list"><button v-for="record in runningRecords" :key="record.id" :style="runningMemberStyle(record)" :disabled="write.locked.value" @click="showRunning(record)">{{ space.members.find(member => member.id === record.member_id)?.nickname }} · {{ timeLabel(record.starts_at) }} · 进行中</button></div><div class="time-navigation"><button class="time-today" :disabled="write.locked.value" @click="goToday">今天</button><div class="time-period"><button :disabled="write.locked.value" :aria-label="isDay ? '上一天' : '上一周'" @click="shiftWeek(-1)">‹</button><span class="time-week">{{ isDay ? displayedDays[0]?.toFormat('yyyy年 M月d日') : week.toFormat('yyyy年 M月d日') + ' – ' + week.plus({ days: 6 }).toFormat('M月d日') }}</span><button :disabled="write.locked.value" :aria-label="isDay ? '下一天' : '下一周'" @click="shiftWeek(1)">›</button></div></div><div class="time-actions"><button class="time-fit" :disabled="write.locked.value" @click="resetOverview">全览</button><button aria-label="缩小时间刻度" :disabled="write.locked.value || hourHeight <= 16" @click="zoom(-16)">−</button><button aria-label="放大时间刻度" :disabled="write.locked.value || hourHeight >= 192" @click="zoom(16)">＋</button></div></header>
    <div v-if="error" class="time-alert" role="alert">{{ error }} <button v-if="write.pending.value && !write.busy.value" @click="write.retry()">重试</button><button v-else-if="!form" @click="load()">重新读取</button></div>
    <div v-if="confirmCrossDay && form" class="time-cross-day" role="status">结束跨日记录：{{ form.start.replace('T', ' ') }} 至 {{ form.end.replace('T', ' ') }} <button :disabled="write.locked.value" @click="save(form)">确认</button> <button :disabled="write.locked.value" @click="closeForm()">取消</button></div>
    <div ref="scroll" class="time-scroll" @wheel="wheelZoom" @scroll="hideDetail"><div class="time-grid" :style="{ '--day-count': displayedDays.length, '--member-count': space.members.length, '--hour-height': hourHeight + 'px', '--time-edge': TIME_GRID_EDGE + 'px', minWidth: (62 + displayedDays.length * space.members.length * 85) + 'px' }">
      <div class="time-grid-head"><div class="time-corner"><button :aria-label="isDay ? '当前日视图，切换到周视图' : '当前周视图，切换到日视图'" :disabled="write.locked.value" @click="isDay = !isDay">{{ isDay ? '日' : '周' }}</button></div><div v-for="day in displayedDays" :key="day.toISODate()!" class="time-day-head" :class="{ today: !isDay && day.hasSame(DateTime.now().setZone(TIME_ZONE), 'day') }"><button class="time-date" :disabled="write.locked.value" @click="selectDay(day.toISODate()!)">{{ day.setLocale('zh-CN').toFormat('cccc  M/d') }}</button><div class="time-member-heads"><span v-for="(member, i) in space.members" :key="member.id" :style="memberStyle(i)">{{ member.nickname }}</span></div></div></div>
      <div class="time-grid-body"><div class="time-ruler"><span v-for="h in 24" :key="h" :style="{ top: ((h - 1) * hourHeight) + 'px' }">{{ String(h - 1).padStart(2, '0') }}:00</span><span :style="{ top: (24 * hourHeight) + 'px' }">24:00</span></div><div v-for="day in displayedDays" :key="day.toISODate()!" class="time-day-lanes"><div v-for="(member, i) in space.members" :key="member.id" class="time-lane" :style="memberStyle(i)" :aria-label="day.toISODate() + ' ' + member.nickname + '时间线'" @pointerdown="begin($event, day.toISODate()!, member.id)" @pointermove="move" @pointerup="end" @pointercancel="cancelGesture" @click="touchSlot($event, day.toISODate()!, member.id)"><div v-for="h in 24" :key="h" class="time-hour" :style="{ top: ((h - 1) * hourHeight) + 'px' }"></div><div v-if="gesture && gesture.kind === 'slot' && gesture.day === day.toISODate() && gesture.member === member.id && moved && gesture.to !== gesture.from" class="time-drag-preview" :style="{ top: (Math.min(gesture.from,gesture.to) / 60 * hourHeight) + 'px', height: (Math.abs(gesture.to - gesture.from) / 60 * hourHeight) + 'px' }"><span>{{ timeText(Math.min(gesture.from, gesture.to)) }}–{{ timeText(Math.max(gesture.from, gesture.to)) }}</span></div><div v-for="record in itemsFor(day, member.id)" :key="record.id" class="time-event-position" :class="{ highlighted: highlightedRecord === record.id }" :data-record-id="record.id" @mouseenter="showDetail($event, record, i)" @mouseleave="hideDetail" @focusin="showDetail($event, record, i)" @focusout="hideDetail" :style="eventStyle(previewRecord(record, day.toISODate()!), day, hourHeight)"><button class="time-event" :class="{ running: !record.ends_at, compact: recordCompact(previewRecord(record, day.toISODate()!)), tiny: recordTiny(previewRecord(record, day.toISODate()!)) }" :aria-label="recordDescription(previewRecord(record, day.toISODate()!), member.nickname)" @pointerdown.stop="begin($event, day.toISODate()!, member.id, 'move', record)" @click.stop="eventClick(record, day.toISODate()!, $event)" @dblclick.stop="editRecord(record, day.toISODate()!)" @keydown.enter.stop="editRecord(record, day.toISODate()!)"><strong v-if="!recordCompact(previewRecord(record, day.toISODate()!))" :class="{ 'time-title-editing': editing?.id === record.id && editing.day === day.toISODate() }">{{ record.title || (record.ends_at ? '未命名' : '进行中') }}</strong><span class="time-range">{{ recordCompact(previewRecord(record, day.toISODate()!)) ? (record.title || '未命名') : rangeLabel(previewRecord(record, day.toISODate()!)) }}</span><span v-if="record.ends_at && !recordCompact(previewRecord(record, day.toISODate()!))">{{ durationLabel(previewRecord(record, day.toISODate()!).starts_at, previewRecord(record, day.toISODate()!).ends_at) }}</span></button><div v-if="editing?.id === record.id && editing.day === day.toISODate()" class="time-event-edit" @pointerdown.stop @click.stop @dblclick.stop><input v-model="editing.title" class="time-event-title-input" aria-label="事项名称" maxlength="200" placeholder="未命名" @keydown.enter.prevent="finishEdit" @keydown.esc.prevent="editing = null" @blur="finishEdit" /><button type="button" class="time-event-delete" aria-label="删除记录" :disabled="write.locked.value" @pointerdown.prevent.stop @click.stop="deleteEditing">×</button></div><span class="time-resize top" @pointerdown.stop="begin($event, day.toISODate()!, member.id, 'start', record)"></span><span v-if="record.ends_at" class="time-resize bottom" @pointerdown.stop="begin($event, day.toISODate()!, member.id, 'end', record)"></span></div></div></div></div>
    </div></div>
    <Teleport to="body"><div v-if="detail" class="time-detail" :style="{ ...memberStyle(detail.index), left: detail.left + 'px', top: detail.top + 'px' }" aria-hidden="true"><strong>{{ detail.record.title || '未命名' }}</strong><span>{{ rangeLabel(detail.record) }}</span><span v-if="detail.record.ends_at">{{ durationLabel(detail.record.starts_at, detail.record.ends_at) }}</span></div></Teleport>
    <div v-if="loading && !write.locked.value" class="time-loading" role="status">正在读取…</div>

  </section>
</template>
