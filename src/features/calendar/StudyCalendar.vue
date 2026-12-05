<script setup lang="ts">
import { computed, onActivated, onMounted, onUnmounted, ref, watch } from 'vue'
import type { CalendarOptions, DateSelectArg, DatesSetArg, EventClickArg, EventDropArg } from '@fullcalendar/core'
import type { DateClickArg, EventResizeDoneArg } from '@fullcalendar/interaction'
import FullCalendar from '@fullcalendar/vue3'
import dayGridPlugin from '@fullcalendar/daygrid'
import timeGridPlugin from '@fullcalendar/timegrid'
import interactionPlugin from '@fullcalendar/interaction'
import luxon3Plugin from '@fullcalendar/luxon3'
import zhCn from '@fullcalendar/core/locales/zh-cn'
import { DateTime } from 'luxon'
import { errorMessage, isUncertain, rpc } from '../../lib/supabase'
import type { Member } from '../../lib/types'
import {
  FILTER_LABELS, FILTER_OPTIONS, TIME_ZONE, blankForm, canEdit, defaultView, dragForm,
  partnerOf, queryWindow, readFilter, toEvents, toForm, toPayload, validateForm, visibleSchedules, writeFilter,
  type Filter, type Schedule, type ScheduleForm,
} from './schedule'

const props = defineProps<{ spaceId: string; role: Member; members: Member[] }>()
const emit = defineEmits<{ busy: [value: boolean] }>()

const busy = ref(false)

let alive = true
let contextToken = 0
onUnmounted(() => { alive = false; contextToken++ })

const schedules = ref<Schedule[]>([])
const filter = ref<Filter>(readFilter(props.spaceId))
const view = ref<'timeGridDay' | 'timeGridWeek'>(defaultView(typeof window === 'undefined' ? 1024 : window.innerWidth))
const window_ = ref(queryWindow(view.value, DateTime.now().setZone(TIME_ZONE).toISO() ?? ''))
const calendarReady = ref(false)
const error = ref('')
const notice = ref('')
const form = ref<ScheduleForm | null>(null)
const deleting = ref(false)
const pendingSave = ref<{ payload: Record<string, unknown>; form: ScheduleForm; revert?: () => void } | null>(null)
const pendingDelete = ref<{ payload: Record<string, unknown>; id: string } | null>(null)
let readSeq = 0

const partner = computed(() => partnerOf(props.members, props.role.id))
const shown = computed(() => visibleSchedules(schedules.value, filter.value, props.role.id, partner.value?.id ?? null))
const events = computed(() => toEvents(shown.value, props.members, props.role.id))
const locked = computed(() => busy.value || !!pendingSave.value || !!pendingDelete.value)
// 合成锁：未确认的写入/删除结果期间同步锁住父页面，避免切角色丢请求。
watch(locked, value => emit('busy', value), { flush: 'sync' })

function labelFor(option: Filter): string {
  if (option === 'partner') return partner.value?.nickname ?? '搭档'
  return FILTER_LABELS[option]
}

function setFilter(option: Filter) {
  filter.value = option
  writeFilter(props.spaceId, option)
}

async function load() {
  const token = contextToken
  const seq = ++readSeq
  const target = window_.value
  try {
    const data = await rpc<Schedule[]>('space_schedules', {
      p_space: props.spaceId,
      p_start: target.start,
      p_end: target.end,
    })
    // 旧日期窗口的迟到响应不能覆盖新窗口的数据。
    if (!alive || token !== contextToken || seq !== readSeq) return
    if (target.start !== window_.value.start || target.end !== window_.value.end) return
    schedules.value = Array.isArray(data) ? data : []
  } catch (cause) {
    if (!alive || token !== contextToken || seq !== readSeq) return
    error.value = errorMessage(cause)
  }
}

watch(() => [props.spaceId, props.role.id] as const, () => {
  contextToken++
  form.value = null
  pendingSave.value = null
  pendingDelete.value = null
  error.value = ''
  notice.value = ''
  if (props.spaceId) {
    filter.value = readFilter(props.spaceId)
    void load()
  }
})

function syncWindow(type: string, anchorISO: string) {
  const normalized = (type === 'timeGridDay' || type === 'timeGridWeek' ? type : 'dayGridMonth')
  if (normalized === 'timeGridDay' || normalized === 'timeGridWeek') view.value = normalized
  const next = queryWindow(normalized, anchorISO)
  if (next.start === window_.value.start && next.end === window_.value.end) return
  window_.value = next
  void load()
}

// 待确认的保存/删除期间不允许换表单，避免冻结的请求内容被覆盖。
function canOpenForm(): boolean {
  if (!locked.value) return true
  notice.value = '当前操作还在等待确认，请先重试或关闭表单。'
  return false
}

function nextSlot(): Date {
  const now = DateTime.now().setZone(TIME_ZONE)
  return now.plus({ minutes: 30 - (now.minute % 30) }).set({ second: 0, millisecond: 0 }).toJSDate()
}

function openCreate(start?: Date | string) {
  if (!canOpenForm()) return
  const date = start === undefined ? nextSlot() : start instanceof Date ? start : new Date(start)
  form.value = blankForm(date, props.role.id, 30)
  error.value = ''
  notice.value = ''
}

function openEdit(id: string) {
  if (!canOpenForm()) return
  const schedule = schedules.value.find(item => item.id === id)
  if (!schedule) return
  form.value = toForm(schedule)
  error.value = ''
  notice.value = ''
  if (!canEdit(schedule, props.role.id)) {
    notice.value = '这是一条个人安排，仅参与角色可修改。'
  }
}

async function sendSave(payload: Record<string, unknown>, snapshot: ScheduleForm, revert?: () => void) {
  const token = contextToken
  busy.value = true
  error.value = ''
  try {
    const saved = await rpc<Schedule>('space_save_schedule', payload)
    if (!alive || token !== contextToken) return
    pendingSave.value = null
    notice.value = '日程已保存。'
    form.value = null
    if (saved?.id) {
      const index = schedules.value.findIndex(item => item.id === saved.id)
      if (index >= 0) schedules.value[index] = saved
      else if (!revert) void load()
    }
    await load()
  } catch (cause) {
    if (!alive || token !== contextToken) return
    if (isUncertain(cause)) {
      // 网络不确定：保留原请求内容与卡片，重试时原样重发。
      pendingSave.value = { payload, form: { ...snapshot }, revert }
      error.value = '网络未能确认保存结果。已保留原请求，可直接重试。'
    } else {
      if (revert) revert()
      form.value = null
      error.value = errorMessage(cause)
      await load()
    }
  } finally {
    if (alive && token === contextToken) busy.value = false
  }
}

async function submitForm() {
  if (!form.value || busy.value) return
  const isNew = !form.value.id
  const message = validateForm(form.value, props.role.id, isNew)
  if (message) {
    error.value = message
    return
  }
  const requestId = crypto.randomUUID()
  const payload = toPayload(props.spaceId, props.role.id, form.value, requestId) as unknown as Record<string, unknown>
  await sendSave(payload, { ...form.value })
}

async function retrySave() {
  if (!pendingSave.value || busy.value) return
  const pending = pendingSave.value
  await sendSave(pending.payload, pending.form, pending.revert)
}

async function sendDelete(payload: Record<string, unknown>, id: string) {
  const token = contextToken
  busy.value = true
  deleting.value = true
  error.value = ''
  try {
    await rpc('space_delete_schedule', payload)
    if (!alive || token !== contextToken) return
    pendingDelete.value = null
    schedules.value = schedules.value.filter(item => item.id !== id)
    notice.value = '日程已删除。'
    form.value = null
  } catch (cause) {
    if (!alive || token !== contextToken) return
    if (isUncertain(cause)) {
      // 删除结果不明：冻结原 payload 与 id，确认前不关闭表单、不换上下文。
      pendingDelete.value = { payload, id }
      error.value = '网络未能确认删除结果。已保留原请求，可直接重试。'
    } else {
      error.value = errorMessage(cause)
      pendingDelete.value = null
      await load()
    }
  } finally {
    if (alive && token === contextToken) {
      busy.value = false
      deleting.value = false
    }
  }
}

async function removeForm() {
  if (!form.value?.id || busy.value) return
  const schedule = schedules.value.find(item => item.id === form.value?.id)
  if (!schedule) {
    error.value = '这条日程已被删除，请刷新。'
    form.value = null
    return
  }
  const payload: Record<string, unknown> = {
    p_space: props.spaceId,
    p_role: props.role.id,
    p_id: schedule.id,
    p_expected_version: schedule.version,
    p_request_id: crypto.randomUUID(),
  }
  await sendDelete(payload, schedule.id)
}

async function retryDelete() {
  if (!pendingDelete.value || busy.value) return
  const pending = pendingDelete.value
  await sendDelete(pending.payload, pending.id)
}

function commitDrag(arg: { event: { id: string, start: Date | null, end: Date | null }, revert: () => void }) {
  if (!canOpenForm()) { arg.revert(); return }
  const schedule = schedules.value.find(item => item.id === arg.event.id)
  if (!schedule) { arg.revert(); return }
  if (!canEdit(schedule, props.role.id)) {
    arg.revert()
    error.value = '个人安排只有参与角色可以修改。'
    return
  }
  const start = arg.event.start ? DateTime.fromJSDate(arg.event.start, { zone: TIME_ZONE }) : null
  const end = arg.event.end ? DateTime.fromJSDate(arg.event.end, { zone: TIME_ZONE }) : start?.plus({ minutes: 30 }) ?? null
  if (!start || !end || !start.isValid || !end.isValid) { arg.revert(); return }
  if (end.toMillis() <= start.toMillis()) { arg.revert(); error.value = '结束时间必须晚于开始时间。'; return }
  const next = dragForm(schedule, start.toISO() ?? '', end.toISO() ?? '')
  const payload = toPayload(props.spaceId, props.role.id, next, crypto.randomUUID()) as unknown as Record<string, unknown>
  void sendSave(payload, next, arg.revert)
}

type CalendarApiLike = { updateSize?: () => void }
const calendarRef = ref<{ getApi?: () => CalendarApiLike | null } | null>(null)

const calendarOptions = computed<CalendarOptions>(() => ({
  plugins: [dayGridPlugin, timeGridPlugin, interactionPlugin, luxon3Plugin],
  initialView: view.value,
  timeZone: TIME_ZONE,
  locale: zhCn,
  headerToolbar: { left: 'prev,next today', center: 'title', right: 'timeGridDay,timeGridWeek,dayGridMonth' },
  buttonText: { today: '今天', day: '日', week: '周', month: '月' },
  height: 'auto',
  allDaySlot: false,
  nowIndicator: true,
  editable: true,
  selectable: true,
  longPressDelay: 250,
  events: events.value,
  datesSet: (arg: DatesSetArg) => syncWindow(arg.view.type, arg.startStr),
  dateClick: (arg: DateClickArg) => openCreate(arg.date),
  select: (arg: DateSelectArg) => openCreate(arg.start),
  eventClick: (arg: EventClickArg) => openEdit(arg.event.id),
  eventDrop: (arg: EventDropArg) => commitDrag(arg),
  eventResize: (arg: EventResizeDoneArg) => commitDrag(arg),
}))

onMounted(() => {
  calendarReady.value = true
  void load()
})

onActivated(() => {
  // KeepAlive 重新显示时刷新并重算尺寸；页面隐藏在后台时不轮询。
  if (typeof document !== 'undefined' && document.hidden) return
  calendarRef.value?.getApi?.()?.updateSize?.()
  void load()
})
</script>

<template>
  <section class="calendar">
    <div class="section-heading">
      <div>
        <h1>学习日程</h1>
        <p class="muted">当前角色 {{ role.nickname }}。日程只用于安排时间，不创建学习进度。</p>
      </div>
      <div class="head-actions">
        <div class="filter" role="group" aria-label="按角色筛选">
          <button
            v-for="option in FILTER_OPTIONS"
            :key="option"
            type="button"
            :class="{ selected: filter === option }"
            :aria-pressed="filter === option"
            :disabled="locked"
            @click="setFilter(option)"
          >{{ labelFor(option) }}</button>
        </div>
        <button type="button" class="primary" :disabled="locked" @click="openCreate()">新建日程</button>
      </div>
    </div>

    <p v-if="error" class="error" role="alert">
      {{ error }}
      <button v-if="pendingSave" type="button" class="text-button" :disabled="busy" @click="retrySave">用原请求重试</button>
    </p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <div class="calendar-panel" :aria-busy="busy">
      <FullCalendar v-if="calendarReady" ref="calendarRef" :options="calendarOptions" />
    </div>
    <p class="muted hint">点空白时间或“新建日程”新建，点已有安排修改或删除；拖动和拉伸同样走版本检查，失败会恢复原位。</p>

    <form v-if="form" class="panel schedule-form" @submit.prevent="submitForm">
      <div class="section-heading">
        <h2>{{ form.id ? '修改日程' : '新建日程' }}</h2>
        <button type="button" class="text-button" :disabled="locked" @click="form = null">关闭</button>
      </div>
      <label>标题<input v-model="form.title" required maxlength="120" :disabled="locked" /></label>
      <div class="form-row">
        <label>开始<input v-model="form.start" type="datetime-local" step="60" required :disabled="locked" /></label>
        <label>结束<input v-model="form.end" type="datetime-local" step="60" required :disabled="locked" /></label>
      </div>
      <fieldset class="participants">
        <legend>参与角色</legend>
        <label v-for="member in members" :key="member.id" class="checkbox">
          <input v-model="form.participants" type="checkbox" :value="member.id" :disabled="locked" />
          <span>{{ member.nickname }}</span>
        </label>
        <p class="muted">两个角色都选为一条共同安排；只选一个角色为个人安排。</p>
      </fieldset>
      <div class="actions">
        <button type="submit" class="primary" :disabled="locked">{{ busy ? '保存中…' : '保存' }}</button>
        <button v-if="form.id" type="button" class="secondary" :disabled="locked || deleting" @click="removeForm">{{ deleting ? '删除中…' : '删除' }}</button>
        <button v-if="pendingDelete" type="button" class="secondary" :disabled="busy" @click="retryDelete">用原请求重试删除</button>
        <button v-if="pendingSave" type="button" class="secondary" :disabled="busy" @click="retrySave">用原请求重试</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.calendar{display:flex;flex-direction:column;gap:18px}
.calendar .section-heading{align-items:flex-start;margin-bottom:0}
.calendar .section-heading p{margin:6px 0 0;font-size:13px}
.head-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.filter{display:flex;gap:4px;padding:4px;background:#e9ede2;border:1px solid #e0e5d9;border-radius:10px}
.filter button{padding:8px 20px;min-height:38px;border-radius:6px;background:transparent;color:#7c8876;font-size:13px}
.filter button.selected{background:#fffefa;box-shadow:0 2px 4px #384c2a0c;color:var(--green,#28594b);font-weight:600}
.calendar-panel{background:var(--paper,#fffefa);border:1px solid var(--line,#e1e5db);border-radius:14px;padding:14px}
.hint{font-size:12px;color:#7b8874;margin:0}
.schedule-form{padding:24px}
.schedule-form label{font-size:13px;margin-bottom:16px}
.schedule-form input{margin-top:7px}
.form-row{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.participants{border:1px solid var(--line,#e1e5db);border-radius:10px;padding:14px 16px;margin:0 0 18px;font-size:13px}
.participants legend{padding:0 6px;color:#62765a}
.checkbox{display:inline-flex;align-items:center;gap:8px;margin:0 18px 0 0}
.checkbox input{width:18px;height:18px;accent-color:var(--green,#28594b)}
.actions{display:flex;gap:12px;flex-wrap:wrap}
@media(max-width:760px){
  .head-actions{width:100%;flex-direction:column;align-items:stretch;gap:10px}
  .calendar .section-heading{flex-direction:column;gap:12px}
  .filter{width:100%}
  .filter button{flex:1;padding:8px 10px}
  .form-row{grid-template-columns:1fr}
  .schedule-form{padding:18px}
  .calendar-panel{padding:8px}
}
</style>