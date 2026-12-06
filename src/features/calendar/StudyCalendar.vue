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
import { errorMessage, rpc } from '../../lib/supabase'
import { useWriteRequest } from '../../lib/useWriteRequest'
import type { Member, RpcArgs, Schedule } from '../../lib/types'
import {
  ALL_MEMBERS, TIME_ZONE, canEdit, defaultView, dragForm, finishForm, isRunning,
  memberLabel, queryWindow, rangeForm, readFilter, startForm, toEvents, toForm, toPayload,
  validateForm, visibleSchedules, writeFilter, type Filter, type ScheduleForm,
} from './schedule'

const props = defineProps<{ spaceId: string; role: Member; members: Member[] }>()
const emit = defineEmits<{ busy: [value: boolean] }>()


let alive = true
let contextToken = 0
onUnmounted(() => { alive = false; contextToken++ })

const schedules = ref<Schedule[]>([])
const memberIds = computed(() => props.members.map(member => member.id))
/** 新记录的归属成员（默认当前角色）；只决定归属，不限制能改谁。 */
const owner = ref<string>(props.role.id)
const filter = ref<Filter>(readFilter(props.spaceId, memberIds.value))
const view = ref<'timeGridDay' | 'timeGridWeek'>(defaultView(typeof window === 'undefined' ? 1024 : window.innerWidth))
const window_ = ref(queryWindow(view.value, DateTime.now().setZone(TIME_ZONE).toISO() ?? ''))
const calendarReady = ref(false)
const error = ref('')
const notice = ref('')
const form = ref<ScheduleForm | null>(null)
type CalendarWrite =
  | { kind: 'save'; payload: RpcArgs<'space_save_schedule'>; form: ScheduleForm; revert?: () => void }
  | { kind: 'delete'; payload: RpcArgs<'space_delete_schedule'>; id: string }
const write = useWriteRequest<CalendarWrite, Schedule | null>({
  async execute(command) {
    if (command.kind === 'save') return await rpc('space_save_schedule', command.payload)
    await rpc('space_delete_schedule', command.payload)
    return null
  },
  onAttempt() { error.value = '' },
  async onSuccess(command, saved) {
    form.value = null
    if (command.kind === 'save' && saved) {
      notice.value = saved.ends_at === null ? '已开始记录，结束后再补结束时间。' : '记录已保存。'
      const index = schedules.value.findIndex(item => item.id === saved.id)
      if (index >= 0) schedules.value[index] = saved
      await load()
    } else if (command.kind === 'delete') {
      schedules.value = schedules.value.filter(item => item.id !== command.id)
      notice.value = '记录已删除。'
    }
  },
  async onRejected(command, cause) {
    if (command.kind === 'save') { command.revert?.(); form.value = null }
    error.value = errorMessage(cause)
    await load()
  },
  onUncertain(command) {
    error.value = command.kind === 'save'
      ? '网络未能确认保存结果。已保留原请求，可直接重试。'
      : '网络未能确认删除结果。已保留原请求，可直接重试。'
  },
  onEffectError(cause) { error.value = `操作已确认，但页面更新失败：${errorMessage(cause)}` },
})
const { busy, locked } = write
const pendingSave = computed(() => !busy.value && write.pending.value?.kind === 'save' ? write.pending.value : null)
const pendingDelete = computed(() => !busy.value && write.pending.value?.kind === 'delete' ? write.pending.value : null)
const deleting = computed(() => busy.value && write.pending.value?.kind === 'delete')
const editingRunning = computed(() => {
  if (!form.value?.id || form.value.end) return false
  return schedules.value.some(item => item.id === form.value?.id && isRunning(item))
})
let readSeq = 0

const shown = computed(() => visibleSchedules(schedules.value, filter.value))
const events = computed(() => toEvents(shown.value, props.members, props.role.id))
const filterOptions = computed(() => [ALL_MEMBERS, ...memberIds.value])
// 合成锁：未确认的写入/删除结果期间同步锁住父页面，避免切角色丢请求。
watch(locked, value => emit('busy', value), { flush: 'sync' })

function labelFor(option: Filter): string {
  if (option === ALL_MEMBERS) return '全体'
  return memberLabel(option, props.members)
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
    const data = await rpc('space_schedules', {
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
  write.reset()
  error.value = ''
  notice.value = ''
  // 归属默认跟随当前角色，只在归属失效时才改，避免切窗口时覆盖用户的选择。
  if (!memberIds.value.includes(owner.value)) owner.value = props.role.id
  if (props.spaceId) {
    filter.value = readFilter(props.spaceId, memberIds.value)
    void load()
  }
})

// 成员增删后，失效的成员筛选退回全体；归属失效则回到当前角色。
watch(memberIds, ids => {
  if (filter.value !== ALL_MEMBERS && !ids.includes(filter.value)) {
    filter.value = ALL_MEMBERS
    writeFilter(props.spaceId, ALL_MEMBERS)
  }
  if (!ids.includes(owner.value)) owner.value = props.role.id
})

function syncWindow(type: string, anchorISO: string, endISO?: string) {
  const normalized = (type === 'timeGridDay' || type === 'timeGridWeek' ? type : 'dayGridMonth')
  if (normalized === 'timeGridDay' || normalized === 'timeGridWeek') view.value = normalized
  const next = endISO ? { start: anchorISO, end: endISO } : queryWindow(normalized, anchorISO)
  if (next.start === window_.value.start && next.end === window_.value.end) return
  window_.value = next
  void load()
}

// 待确认的保存/删除期间不再接新的写入，避免冻结的请求内容被覆盖。
function canOpenForm(): boolean {
  if (!locked.value) return true
  notice.value = '当前操作还在等待确认，请先重试或稍后再点。'
  return false
}

function nowDate(): Date {
  return DateTime.now().setZone(TIME_ZONE).set({ second: 0, millisecond: 0 }).toJSDate()
}

/** 新记录默认归当前角色；归属只是登记对象，空间内任何角色都能代记与修改。 */
function recordOwner(): string {
  return memberIds.value.includes(owner.value) ? owner.value : props.role.id
}

function runningFor(memberId: string): Schedule | null {
  return schedules.value.find(item => item.member_id === memberId && isRunning(item)) ?? null
}

/** 拖选一段范围：标题可空，按完整起止立即保存一次，不按整点/半点取整。 */
async function createFromSelection(arg: DateSelectArg) {
  if (!canOpenForm()) return
  const snapshot = rangeForm(arg.start, arg.end, recordOwner())
  const message = validateForm(snapshot)
  if (message) { error.value = message; return }
  error.value = ''
  notice.value = ''
  await sendSave(toPayload(props.spaceId, props.role.id, snapshot, crypto.randomUUID()), snapshot)
}

/**
 * 点单个刻度：归属成员没有进行中就立刻从这一刻开始；
 * 已有进行中就把这一刻当成结束时间更新同一条，早于开始时间则拒绝且不新建。
 */
async function clickSlot(arg: DateClickArg) {
  if (!canOpenForm()) return
  const member = recordOwner()
  const running = runningFor(member)
  if (running) {
    const snapshot = finishForm(running, arg.date)
    if (validateForm(snapshot)) {
      error.value = '结束时间必须晚于开始时间：这一刻早于进行中的开始时间，不会新建记录。'
      return
    }
    error.value = ''
    notice.value = ''
    await sendSave(toPayload(props.spaceId, props.role.id, snapshot, crypto.randomUUID()), snapshot)
    return
  }
  const snapshot = startForm(arg.date, member)
  error.value = ''
  notice.value = ''
  await sendSave(toPayload(props.spaceId, props.role.id, snapshot, crypto.randomUUID()), snapshot)
}

function openEdit(id: string) {
  if (!canOpenForm()) return
  const schedule = schedules.value.find(item => item.id === id)
  if (!schedule) return
  form.value = toForm(schedule)
  error.value = ''
  notice.value = isRunning(schedule)
    ? '这条记录进行中：可点「结束记录」补结束时间，也可直接改归属成员或时间。'
    : ''
}

async function sendSave(payload: RpcArgs<'space_save_schedule'>, snapshot: ScheduleForm, revert?: () => void) {
  await write.start({ kind: 'save', payload, form: snapshot, revert })
}

async function submitForm() {
  if (!form.value || busy.value) return
  const message = validateForm(form.value)
  if (message) {
    error.value = message
    return
  }
  const requestId = crypto.randomUUID()
  const payload = toPayload(props.spaceId, props.role.id, form.value, requestId)
  await sendSave(payload, { ...form.value })
}

async function retrySave() { if (pendingSave.value) await write.retry() }

/** 快速开始：标题可空，用当前归属成员立即落一条进行中的记录；重复开始由服务端拒绝。 */
async function startRecording() {
  if (busy.value) return
  if (!canOpenForm()) return
  const snapshot = startForm(nowDate(), recordOwner())
  error.value = ''
  notice.value = ''
  await sendSave(toPayload(props.spaceId, props.role.id, snapshot, crypto.randomUUID()), snapshot)
}

/** 结束：更新同一条记录，只补结束时间。 */
async function finishRecording() {
  if (!form.value?.id || busy.value) return
  const schedule = schedules.value.find(item => item.id === form.value?.id)
  if (!schedule) {
    error.value = '这条记录已被删除，请刷新。'
    form.value = null
    return
  }
  const snapshot = finishForm(schedule, nowDate())
  const message = validateForm(snapshot)
  if (message) {
    error.value = message
    return
  }
  form.value = snapshot
  await sendSave(toPayload(props.spaceId, props.role.id, snapshot, crypto.randomUUID()), snapshot)
}

async function sendDelete(payload: RpcArgs<'space_delete_schedule'>, id: string) {
  await write.start({ kind: 'delete', payload, id })
}

async function removeForm() {
  if (!form.value?.id || busy.value) return
  const schedule = schedules.value.find(item => item.id === form.value?.id)
  if (!schedule) {
    error.value = '这条记录已被删除，请刷新。'
    form.value = null
    return
  }
  const payload: RpcArgs<'space_delete_schedule'> = {
    p_space: props.spaceId,
    p_role: props.role.id,
    p_id: schedule.id,
    p_expected_version: schedule.version,
    p_request_id: crypto.randomUUID(),
  }
  await sendDelete(payload, schedule.id)
}

async function retryDelete() { if (pendingDelete.value) await write.retry() }

/** 拖动/拉伸复用同一保存入口；进行中的记录只移动开始，不擅自补结束时间。 */
function commitDrag(arg: { event: { id: string, start: Date | null, end: Date | null }, revert: () => void }) {
  if (!canOpenForm()) { arg.revert(); return }
  const schedule = schedules.value.find(item => item.id === arg.event.id)
  if (!schedule) { arg.revert(); return }
  if (!canEdit(props.role.id)) { arg.revert(); return }
  const start = arg.event.start ? DateTime.fromJSDate(arg.event.start, { zone: TIME_ZONE }) : null
  if (!start || !start.isValid) { arg.revert(); return }
  let endISO: string | null = null
  if (!isRunning(schedule)) {
    const end = arg.event.end ? DateTime.fromJSDate(arg.event.end, { zone: TIME_ZONE }) : start.plus({ minutes: 30 })
    if (!end || !end.isValid) { arg.revert(); return }
    if (end.toMillis() <= start.toMillis()) { arg.revert(); error.value = '结束时间必须晚于开始时间。'; return }
    endISO = end.toISO() ?? null
  }
  const next = dragForm(schedule, start.toISO() ?? '', endISO)
  const payload = toPayload(props.spaceId, props.role.id, next, crypto.randomUUID())
  void sendSave(payload, next, arg.revert)
}

function resizeEvent(arg: EventResizeDoneArg) {
  const schedule = schedules.value.find(item => item.id === arg.event.id)
  if (schedule && isRunning(schedule)) {
    arg.revert()
    error.value = '进行中的记录请用「结束记录」补结束时间。'
    return
  }
  commitDrag(arg)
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
  // 需要真的拖出一段才触发 select，避免一次点击同时触发 select 与 dateClick 造成两次写入。
  selectMinDistance: 10,
  eventResizableFromStart: true,
  longPressDelay: 250,
  events: events.value,
  datesSet: (arg: DatesSetArg) => syncWindow(arg.view.type, arg.startStr, arg.endStr),
  dateClick: (arg: DateClickArg) => clickSlot(arg),
  select: (arg: DateSelectArg) => createFromSelection(arg),
  eventClick: (arg: EventClickArg) => openEdit(arg.event.id),
  eventDrop: (arg: EventDropArg) => commitDrag(arg),
  eventResize: (arg: EventResizeDoneArg) => resizeEvent(arg),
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
        <p class="muted">当前角色 {{ role.nickname }}。每条记录只归一位成员，空间内任何成员都能代记、编辑或删除。日程只用于安排时间，不创建学习进度。</p>
      </div>
      <div class="head-actions">
        <div class="filter" role="group" aria-label="按成员筛选">
          <button
            v-for="option in filterOptions"
            :key="option"
            type="button"
            :class="{ selected: filter === option }"
            :aria-pressed="filter === option"
            :disabled="locked"
            @click="setFilter(option)"
          >{{ labelFor(option) }}</button>
        </div>
        <label class="owner">记录归属成员
          <select v-model="owner" :disabled="locked" aria-label="记录归属成员">
            <option v-for="member in members" :key="member.id" :value="member.id">{{ member.nickname }}</option>
          </select>
        </label>
        <button type="button" class="secondary" :disabled="locked" @click="startRecording">开始记录</button>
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
    <p class="muted hint">在日历上拖选一段时间即保存一条完整记录；点单个刻度按“记录归属成员”开始或结束记录，结束早于开始会被拒绝；点已有记录可改标题、成员与起止，拖动和拉伸（含开始端）同样走版本检查，失败会恢复原位。每位成员同时最多一条进行中的记录。</p>

    <form v-if="form" class="panel schedule-form" @submit.prevent="submitForm">
      <div class="section-heading">
        <h2>修改记录</h2>
        <button type="button" class="text-button" :disabled="locked" @click="form = null">关闭</button>
      </div>
      <label>标题（可空）<input v-model="form.title" maxlength="120" placeholder="不填就是未命名记录" :disabled="locked" /></label>
      <div class="form-row">
        <label>开始<input v-model="form.start" type="datetime-local" step="60" required :disabled="locked" /></label>
        <label>结束<input v-model="form.end" type="datetime-local" step="60" :disabled="locked" /></label>
      </div>
      <label>归属成员
        <select v-model="form.member_id" :disabled="locked">
          <option v-for="member in members" :key="member.id" :value="member.id">{{ member.nickname }}</option>
        </select>
      </label>
      <p class="muted hint">结束留空即为进行中；同一成员同时只能有一条进行中的记录，需要先点“结束记录”。</p>
      <div class="actions">
        <button type="submit" class="primary" :disabled="locked">{{ busy ? '保存中…' : '保存' }}</button>
        <button v-if="editingRunning" type="button" class="secondary" :disabled="locked" @click="finishRecording">结束记录</button>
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
.filter{display:flex;gap:4px;padding:4px;background:#e9ede2;border:1px solid #e0e5d9;border-radius:10px;flex-wrap:wrap}
.filter button{padding:8px 16px;min-height:38px;border-radius:6px;background:transparent;color:#7c8876;font-size:13px}
.filter button.selected{background:#fffefa;box-shadow:0 2px 4px #384c2a0c;color:var(--green,#28594b);font-weight:600}
.owner{display:flex;align-items:center;gap:8px;font-size:13px;color:#62765a}
.owner select{margin:0;min-height:34px;padding:4px 8px;border-radius:8px;border:1px solid var(--line,#e1e5db);background:#fffefa;color:#3c4a36}
.calendar-panel{background:var(--paper,#fffefa);border:1px solid var(--line,#e1e5db);border-radius:14px;padding:14px}
.hint{font-size:12px;color:#7b8874;margin:0}
.schedule-form{padding:24px}
.schedule-form label{font-size:13px;margin-bottom:16px}
.schedule-form input,.schedule-form select{margin-top:7px}
.form-row{display:grid;grid-template-columns:1fr 1fr;gap:16px}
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