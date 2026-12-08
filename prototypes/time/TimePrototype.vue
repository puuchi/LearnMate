<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { clock, dateKey, dayMs, demoNow, duration, localInput, members, minuteMs, monday, sampleEntries, stamp, today, type Entry, type Member } from './sample'

const props = defineProps<{ layout: 'week' | 'day' }>()
const storageKey = 'learnmate.time-prototype.' + props.layout
const hourHeight = 72
const weekdays = ['一', '二', '三', '四', '五', '六', '日']

function getEntries(): Entry[] {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved) return JSON.parse(saved) as Entry[]
  } catch { /* Storage can be unavailable in a restricted preview. */ }
  return sampleEntries.map(entry => ({ ...entry }))
}

const entries = ref(getEntries())
watch(entries, value => {
  try { localStorage.setItem(storageKey, JSON.stringify(value)) } catch { /* The current session remains usable. */ }
}, { deep: true })

const activeDay = ref(today)
const weekStart = ref(monday)
const scrollArea = ref<HTMLElement>()
const notice = ref('')
const error = ref('')
const hover = ref<{ lane: string; minute: number }>()
const keyboardMinute = ref(9 * 60)
const slot = ref<{ date: string; member: Member; minute: number }>()
const draft = ref<{ id?: string; memberId: string; title: string; start: string; end: string }>()
const dialog = ref<HTMLDialogElement>()
const drag = ref<{ pointer: number; lane: string; member: Member; date: string; from: number; to: number; edge?: 'start' | 'end'; entry?: Entry }>()

const dates = computed(() => weekdays.map((name, i) => {
  const key = dateKey(stamp(weekStart.value) + i * dayMs)
  const day = Number(key.slice(8))
  return { name, key, day, short: Number(key.slice(5, 7)) + ' 月 ' + day + ' 日' }
}))
const selected = computed(() => dates.value.find(day => day.key === activeDay.value) ?? dates.value[0]!)
const visible = computed(() => props.layout === 'week' ? dates.value : [selected.value])
const rangeLabel = computed(() => dates.value[0]!.short + ' – ' + dates.value[6]!.short)
const running = computed(() => members.flatMap(member => {
  const entry = runningFor(member.id)
  return entry ? [{ member, entry }] : []
}))
const laneKey = (day: string, memberId: string) => day + ':' + memberId
const runningFor = (id: string) => entries.value.find(entry => entry.memberId === id && entry.end === null)
const onDay = (entry: Entry, day: string) => entry.start < stamp(day) + dayMs && endFor(entry) > stamp(day)
const endFor = (entry: Entry) => entry.end ?? Math.max(demoNow, entry.start + 25 * minuteMs)
const timeAt = (day: string, minute: number) => stamp(day) + minute * minuteMs
const percent = (minute: number) => minute / 1440 * 100 + '%'

function total(memberId: string) {
  const bounds = props.layout === 'week' ? [stamp(weekStart.value), stamp(weekStart.value) + 7 * dayMs] : [stamp(activeDay.value), stamp(activeDay.value) + dayMs]
  const sum = entries.value.filter(item => item.memberId === memberId && item.end !== null).reduce((minutes, entry) =>
    minutes + Math.max(0, Math.min(entry.end!, bounds[1]!) - Math.max(entry.start, bounds[0]!)), 0)
  return sum ? duration(sum) : '—'
}

function daysWithEntries(day: string) { return entries.value.filter(entry => onDay(entry, day)).length }

function goToDay(day: string) {
  activeDay.value = day
  if (props.layout === 'week') nextTick(() => revealDay(day))
}

function revealDay(day: string) {
  const area = scrollArea.value
  const header = area?.querySelector<HTMLElement>('[data-day="' + day + '"]')
  if (area && header && area.scrollWidth > area.clientWidth) {
    area.scrollLeft += header.getBoundingClientRect().left - area.getBoundingClientRect().left - 53
  }
}

function shiftWeek(by: number) {
  weekStart.value = dateKey(stamp(weekStart.value) + by * 7 * dayMs)
  goToDay(dateKey(stamp(activeDay.value) + by * 7 * dayMs))
}

function goToday() { weekStart.value = monday; goToDay(today) }

onMounted(() => {
  if (scrollArea.value) scrollArea.value.scrollTop = hourHeight * 8
  revealDay(activeDay.value)
})

function memberStyle(member: Member) { return { '--member': member.color, '--tint': member.tint } }

function itemsFor(day: string, memberId: string) {
  const start = stamp(day)
  const items = entries.value.filter(entry => entry.memberId === memberId && onDay(entry, day))
    .sort((a, b) => a.start - b.start || endFor(b) - endFor(a))
  const tracks: number[] = []
  let block: { entry: Entry; track: number; columns: number }[] = []
  let blockEnd = 0
  const result: typeof block = []
  const finish = () => {
    for (const item of block) item.columns = tracks.length
    result.push(...block)
    block = []
    tracks.length = 0
  }
  for (const entry of items) {
    if (entry.start >= blockEnd) finish()
    let track = tracks.findIndex(end => end <= entry.start)
    if (track === -1) track = tracks.length
    tracks[track] = endFor(entry)
    blockEnd = Math.max(blockEnd, endFor(entry))
    block.push({ entry, track, columns: 1 })
  }
  finish()
  return result.map(({ entry, track, columns }) => {
    const head = Math.max(0, (entry.start - start) / minuteMs)
    const tail = Math.min(1440, (endFor(entry) - start) / minuteMs)
    return {
      entry, short: tail - head < 42, overlap: columns > 1,
      style: { top: percent(head), height: percent(tail - head), left: (track / columns * 100) + '%', width: (100 / columns) + '%' },
    }
  })
}

function minuteAt(event: PointerEvent, target: HTMLElement, rounding: 'floor' | 'round' = 'round') {
  const box = target.getBoundingClientRect()
  const minute = (event.clientY - box.top) / box.height * 1440
  return Math.max(0, Math.min(1440, Math[rounding](minute / 5) * 5))
}

function hoverAt(event: PointerEvent, day: string, member: Member) {
  if (event.pointerType === 'touch' || drag.value) return
  if ((event.target as HTMLElement).closest('.event-position')) {
    hover.value = undefined
    return
  }
  hover.value = { lane: laneKey(day, member.id), minute: Math.min(1435, minuteAt(event, event.currentTarget as HTMLElement, 'floor')) }
}

function beginDrag(event: PointerEvent, day: string, member: Member, entry?: Entry, edge?: 'start' | 'end') {
  if (event.button !== 0 || event.pointerType === 'touch') return
  const target = (event.currentTarget as HTMLElement).closest<HTMLElement>('.lane')
  if (!target) return
  const minute = minuteAt(event, target)
  drag.value = { pointer: event.pointerId, lane: laneKey(day, member.id), member, date: day, from: minute, to: minute, entry, edge }
  target.setPointerCapture(event.pointerId)
}

function moveDrag(event: PointerEvent) {
  if (drag.value?.pointer !== event.pointerId) return
  drag.value.to = minuteAt(event, event.currentTarget as HTMLElement)
}

function finishDrag(event: PointerEvent, day: string, member: Member) {
  const target = event.currentTarget as HTMLElement
  const gesture = drag.value
  drag.value = undefined
  if (event.pointerType === 'touch') return
  if (!gesture || gesture.pointer !== event.pointerId) return
  const minute = Math.min(1440, minuteAt(event, target))
  if (gesture.entry && gesture.edge) {
    if (minute === gesture.from) return
    const original = gesture.entry[gesture.edge]
    if (original !== null) saveEntry({ ...gesture.entry, [gesture.edge]: original + (minute - gesture.from) * minuteMs })
  } else if (Math.abs(gesture.from - minute) >= 5) {
    saveEntry({ id: crypto.randomUUID(), memberId: member.id, title: '', start: timeAt(day, Math.min(gesture.from, minute)), end: timeAt(day, Math.max(gesture.from, minute)) })
  } else {
    quickMark(day, member, Math.min(1435, minute))
  }
}

function laneClick(event: MouseEvent, day: string, member: Member) {
  if (!(event instanceof PointerEvent) || event.pointerType !== 'touch') return
  if (event.target !== event.currentTarget) return
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const minute = Math.max(0, Math.min(1435, Math.round((event.clientY - box.top) / box.height * 288) * 5))
  openSlot(day, member, minute)
}

function keyLane(event: KeyboardEvent, day: string, member: Member) {
  if (event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openSlot(day, member, keyboardMinute.value) }
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    keyboardMinute.value = Math.max(0, Math.min(1435, keyboardMinute.value + (event.key === 'ArrowUp' ? -5 : 5)))
    hover.value = { lane: laneKey(day, member.id), minute: keyboardMinute.value }
    const top = keyboardMinute.value / 60 * hourHeight
    if (scrollArea.value && (top < scrollArea.value.scrollTop || top > scrollArea.value.scrollTop + scrollArea.value.clientHeight - 100)) scrollArea.value.scrollTop = Math.max(0, top - 80)
  }
}

function saveEntry(value: Entry) {
  error.value = ''
  if (!Number.isFinite(value.start) || (value.end !== null && (!Number.isFinite(value.end) || value.end <= value.start))) {
    error.value = '结束时间须晚于开始时间。'
    return false
  }
  if (value.end === null && entries.value.some(entry => entry.memberId === value.memberId && entry.id !== value.id && entry.end === null)) {
    error.value = '这位成员已有一条进行中的记录。'
    return false
  }
  const index = entries.value.findIndex(entry => entry.id === value.id)
  if (index === -1) entries.value.push(value)
  else entries.value[index] = value
  notice.value = (members.find(member => member.id === value.memberId)?.name ?? '') + ' · ' +
    (value.end === null ? clock(value.start) + ' 已开始' : '已保存 ' + clock(value.start) + '–' + clock(value.end) + '，' + duration(value.end - value.start))
  return true
}

function quickMark(day: string, member: Member, minute: number) {
  const at = timeAt(day, minute)
  const current = runningFor(member.id)
  const saved = current ? saveEntry({ ...current, end: at }) : saveEntry({ id: crypto.randomUUID(), memberId: member.id, title: '', start: at, end: null })
  if (saved) closeDialog()
}

function openDialog() { error.value = ''; nextTick(() => { if (!dialog.value?.open) dialog.value?.showModal() }) }
function closeDialog() { dialog.value?.close(); slot.value = undefined; draft.value = undefined; error.value = '' }

function openSlot(day: string, member: Member, minute: number) {
  draft.value = undefined
  slot.value = { date: day, member, minute }
  openDialog()
}

function editEntry(entry: Entry) {
  slot.value = undefined
  draft.value = { id: entry.id, memberId: entry.memberId, title: entry.title, start: localInput(entry.start), end: entry.end === null ? '' : localInput(entry.end) }
  openDialog()
}

function manualRange() {
  const target = slot.value
  if (!target) return
  const start = timeAt(target.date, target.minute)
  draft.value = { memberId: target.member.id, title: '', start: localInput(start), end: localInput(start + 30 * minuteMs) }
  slot.value = undefined
}

function submitDraft() {
  if (!draft.value) return
  const value = draft.value
  const end = value.end ? Date.parse(value.end + '+08:00') : null
  if (saveEntry({ id: value.id ?? crypto.randomUUID(), memberId: value.memberId, title: value.title.trim(), start: Date.parse(value.start + '+08:00'), end })) closeDialog()
}

function removeEntry() {
  if (!draft.value?.id) return
  entries.value = entries.value.filter(entry => entry.id !== draft.value?.id)
  notice.value = '已删除记录'
  closeDialog()
}

function reset() {
  entries.value = sampleEntries.map(entry => ({ ...entry }))
  error.value = ''
  notice.value = '已还原样例'
}
</script>

<template>
  <div class="app-shell">
    <aside class="rail">
      <div class="brand"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span><span>LearnMate</span></div>
      <nav class="choices" aria-label="原型方案">
        <a href="./week.html" :aria-current="layout === 'week' ? 'page' : undefined"><span class="view-symbol week-symbol" aria-hidden="true"></span>整周并排</a>
        <a href="./day.html" :aria-current="layout === 'day' ? 'page' : undefined"><span class="view-symbol day-symbol" aria-hidden="true"></span>按日聚焦</a>
      </nav>
      <section class="rail-members" aria-label="成员时长">
        <h2>{{ layout === 'week' ? '本周时长' : '当日时长' }}</h2>
        <div v-for="member in members" :key="member.id" class="member-total" :style="memberStyle(member)">
          <span class="member-avatar">{{ member.name.slice(-1) }}</span>
          <span>{{ member.name }}</span><span class="total">{{ total(member.id) }}</span>
        </div>
      </section>
      <div class="rail-bottom"><span><i></i> 样例空间</span><button class="plain" type="button" @click="reset">还原样例</button></div>
    </aside>

    <main class="work">
      <header class="page-head">
        <div>
          <div class="date-kicker">{{ dates[0]!.key.slice(0, 4) }} 年 <span></span> {{ Number(selected.key.slice(5, 7)) }} 月</div>
          <h1>学习时间</h1>
        </div>
        <div class="head-actions">
          <div class="week-controls">
            <button class="icon-btn" type="button" aria-label="上一周" @click="shiftWeek(-1)">‹</button>
            <button class="icon-btn" type="button" aria-label="下一周" @click="shiftWeek(1)">›</button>
          </div>
          <button class="today-btn" type="button" @click="goToday">今天</button>
        </div>
      </header>

      <div class="calendar-caption">
        <strong>{{ layout === 'week' ? rangeLabel : selected.short + '，周' + selected.name }}</strong>
        <div class="running-list">
          <button v-for="{ member, entry } in running" :key="entry.id" type="button" :style="memberStyle(member)" @click="editEntry(entry)"><i></i>{{ member.name }}进行中</button>
        </div>
      </div>

      <nav class="day-strip" :class="{ 'week-strip': layout === 'week' }" aria-label="选择日期">
        <button v-for="day in dates" :key="day.key" type="button" :aria-pressed="day.key === activeDay" @click="goToDay(day.key)">
          <span>周{{ day.name }}</span><strong>{{ day.day }}</strong><i v-if="daysWithEntries(day.key)" aria-hidden="true"></i>
        </button>
      </nav>

      <div ref="scrollArea" class="calendar-scroll" :class="layout" :style="{ '--hour': hourHeight + 'px', '--members': members.length, '--days': visible.length }" aria-label="学习时间网格">
        <div class="grid-shell">
          <div class="grid-head">
            <div class="zone">上海</div>
            <div v-for="day in visible" :key="day.key" :data-day="day.key" class="grid-date" :class="{ selected: day.key === activeDay }">
              <button v-if="layout === 'week'" class="date-head" type="button" :aria-pressed="day.key === activeDay" @click="goToDay(day.key)">
                <span>周{{ day.name }}</span><strong>{{ day.day }}</strong>
              </button>
              <div class="members-head">
                <button v-for="member in members" :key="member.id" type="button" :style="memberStyle(member)" :aria-label="day.short + '，' + member.name + '的记录操作'" @click="openSlot(day.key, member, day.key === today ? 650 : 540)">
                  <span class="member-dot"></span>{{ member.name }}
                </button>
              </div>
            </div>
          </div>

          <div class="grid-body">
            <div class="time-ruler" aria-hidden="true">
              <span v-for="hour in 24" :key="hour" :style="{ top: (hour - 1) * hourHeight + 'px' }">{{ String(hour - 1).padStart(2, '0') }}:00</span>
              <span v-if="visible.some(day => day.key === today)" class="now-marker" :style="{ top: (650 / 60 * hourHeight) + 'px' }">{{ clock(demoNow) }}</span>
            </div>
            <div v-for="day in visible" :key="day.key" class="grid-day" :class="{ 'today-lanes': day.key === today }">
              <div v-for="member in members" :key="member.id" class="lane" tabindex="0" :style="memberStyle(member)"
                :aria-label="day.short + '，' + member.name + '的时间列，按 Enter 记录，方向键微调'"
                @focus.self="hover = { lane: laneKey(day.key, member.id), minute: keyboardMinute }" @blur.self="hover = undefined"
                @keydown="keyLane($event, day.key, member)" @pointermove="hoverAt($event, day.key, member); moveDrag($event)"
                @pointerleave="hover = undefined" @pointerdown.self="beginDrag($event, day.key, member)"
                @pointerup="finishDrag($event, day.key, member)" @pointercancel="drag = undefined" @click="laneClick($event, day.key, member)">
                <div v-for="hour in 24" :key="hour" class="hour-line" :style="{ top: (hour - 1) * hourHeight + 'px' }"></div>
                <div v-if="day.key === today" class="now-line" :style="{ top: percent(650) }" aria-hidden="true"></div>
                <div v-if="drag?.lane === laneKey(day.key, member.id)" class="drag-preview" :style="{ top: percent(Math.min(drag.from, drag.to)), height: percent(Math.max(5, Math.abs(drag.to - drag.from))) }"></div>
                <div v-for="{ entry, style, short, overlap } in itemsFor(day.key, member.id)" :key="entry.id" class="event-position" :style="style">
                  <button type="button" class="event" :class="{ ongoing: entry.end === null, short, overlap }"
                    :aria-label="member.name + '，' + (entry.title || '未命名记录') + '，' + clock(entry.start) + (entry.end === null ? '进行中' : '到' + clock(entry.end))"
                    @click.stop="editEntry(entry)">
                    <span class="event-time">{{ clock(entry.start) }}<span v-if="layout === 'day' && entry.end !== null" class="end-time">–{{ clock(entry.end) }}</span></span>
                    <strong>{{ entry.title || '未命名记录' }}</strong>
                    <span v-if="entry.end === null && !short" class="event-meta">进行中</span>
                    <span v-else-if="layout === 'day' && !short && entry.end !== null" class="event-meta">{{ duration(entry.end - entry.start) }}</span>
                  </button>
                  <span v-if="dateKey(entry.start) === day.key" class="resize start-edge" title="拖动调整开始" @pointerdown.stop="beginDrag($event, day.key, member, entry, 'start')"></span>
                  <span v-if="entry.end !== null && dateKey(entry.end) === day.key" class="resize end-edge" title="拖动调整结束" @pointerdown.stop="beginDrag($event, day.key, member, entry, 'end')"></span>
                </div>
                <button v-if="hover?.lane === laneKey(day.key, member.id) && !drag" class="slot-plus" type="button"
                  :style="{ top: percent(hover.minute) }" :aria-label="'在' + clock(timeAt(day.key, hover.minute)) + '记录' + member.name"
                  @pointerdown.stop @pointerup.stop @click.stop="quickMark(day.key, member, hover.minute)">+</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <footer class="calendar-foot"><span v-if="error && !draft && !slot" role="alert">{{ error }}</span><span v-else role="status">{{ notice || '上海时间 · 步长 5 分钟' }}</span><button class="plain mobile-reset" type="button" @click="reset">还原样例</button></footer>
    </main>

    <dialog ref="dialog" aria-labelledby="record-dialog-title" @cancel.prevent="closeDialog" @click.self="closeDialog">
      <div class="dialog-content">
        <template v-if="slot">
          <header><div><div class="date-kicker">{{ slot.member.name }} · {{ clock(timeAt(slot.date, slot.minute)) }}</div><h2 id="record-dialog-title">记录时间</h2></div><button class="icon-btn" type="button" aria-label="关闭" @click="closeDialog">×</button></header>
          <div class="slot-actions">
            <button class="solid" type="button" @click="quickMark(slot.date, slot.member, slot.minute)">{{ runningFor(slot.member.id) ? '结束进行中的记录' : '从此刻开始' }}</button>
            <button class="today-btn" type="button" @click="manualRange">补录一段时间</button>
          </div>
        </template>
        <form v-else-if="draft" @submit.prevent="submitDraft">
          <header><div><div class="date-kicker">{{ members.find(member => member.id === draft?.memberId)?.name }}</div><h2 id="record-dialog-title">{{ draft.id ? '编辑记录' : '补录时间' }}</h2></div><button class="icon-btn" type="button" aria-label="关闭" @click="closeDialog">×</button></header>
          <label>事项<input v-model="draft.title" placeholder="可留空" maxlength="120"></label>
          <label>开始<input v-model="draft.start" type="datetime-local" required></label>
          <label>结束<input v-model="draft.end" type="datetime-local"></label>
          <div class="dialog-actions"><button v-if="draft.id" class="plain delete" type="button" @click="removeEntry">删除记录</button><button class="solid" type="submit">保存</button></div>
        </form>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
      </div>
    </dialog>
  </div>
</template>
