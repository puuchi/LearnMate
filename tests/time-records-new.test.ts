// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { DateTime } from 'luxon'
import TimeRecords from '../src/features/calendar/TimeRecords.vue'
import { useTimeRecords } from '../src/features/calendar/useTimeRecords'
import { memberA, memberB, space } from './helpers'
import type { Schedule } from '../src/lib/types'
const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ rpc: api.rpc, errorMessage: (e: { message?: string }) => e.message || String(e), isUncertain: (e: { uncertain?: boolean }) => !!e.uncertain }))
let rows: Schedule[] = []
let deletedRows = new Map<string, Schedule>()
const wrappers: ReturnType<typeof mount>[] = []
beforeEach(() => { rows = []; deletedRows = new Map(); api.rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
  if (name === 'space_schedules') return structuredClone(rows)
  if (name === 'space_save_schedule') {
    const result: Schedule = { id: String(args.p_id), title: String(args.p_title), starts_at: String(args.p_start), ends_at: args.p_end as string | null, member_id: String(args.p_member), created_by: memberA.id, version: (Number(args.p_expected_version) || 0) + 1, legacy_schedule_id: null }
    rows = [...rows.filter(r => r.id !== result.id), result]; return result
  }
  if (name === 'space_delete_schedule') { const before = rows.find(r => r.id === args.p_id); if (before) deletedRows.set(String(args.p_request_id), before); rows = rows.filter(r => r.id !== args.p_id); return { deleted: true } }
  if (name === 'space_restore_deleted_schedule') { const before = deletedRows.get(String(args.p_delete_request_id)); if (!before) throw { message: 'missing' }; const restored = { ...before, version: before.version + 1 }; rows.push(restored); return restored }
  return {}
}) })
afterEach(() => wrappers.splice(0).forEach(w => w.unmount()))
function setup() { const C = defineComponent({ setup: () => useTimeRecords({ space, role: memberA, active: true }, () => {}), template: '<div />' }); const w = mount(C); wrappers.push(w); return w }
it('点时间开始，再点结束同一记录，归属所选成员', async () => {
  const w = setup(); await flushPromises(); const day = DateTime.now().setZone('Asia/Shanghai').toISODate()!
  w.vm.markSlot(day, memberB.id, 600); await flushPromises()
  const first = rows[0]!; expect(first.member_id).toBe(memberB.id); expect(first.ends_at).toBeNull()
  w.vm.markSlot(day, memberB.id, 660); await flushPromises()
  expect(rows).toHaveLength(1); expect(rows[0]!.id).toBe(first.id); expect(rows[0]!.ends_at).not.toBeNull()
  expect(api.rpc.mock.calls.filter(call => call[0] === 'space_save_schedule')[1]![1]).toMatchObject({ p_id: first.id, p_expected_version: first.version, p_member: memberB.id })
})
it('拖选保存完整起止，结束早于开始不发送', async () => {
  const w = setup(); await flushPromises(); const day = DateTime.now().setZone('Asia/Shanghai').toISODate()!
  w.vm.recordRange(day, memberA.id, 540, 630); await flushPromises()
  expect(rows).toHaveLength(1); expect(w.vm.durationLabel(rows[0]!.starts_at, rows[0]!.ends_at)).toBe('90 分钟')
  w.vm.markSlot(day, memberB.id, 700); await flushPromises(); const count = api.rpc.mock.calls.filter(x => x[0] === 'space_save_schedule').length
  w.vm.markSlot(day, memberB.id, 650); await flushPromises()
  expect(api.rpc.mock.calls.filter(x => x[0] === 'space_save_schedule')).toHaveLength(count)
  expect(w.vm.error).toContain('结束时间必须晚于开始时间')
})
it('未知写入只重试原请求', async () => {
  const w = setup(); await flushPromises(); let attempted = 0
  api.rpc.mockImplementation(async (name: string) => { if (name === 'space_schedules') return []; if (name === 'space_save_schedule' && attempted++ === 0) throw { uncertain: true, message: 'network' }; return { id: 'saved', title: '', starts_at: '2026-12-07T10:00:00+08:00', ends_at: null, member_id: memberA.id, created_by: memberA.id, version: 1, legacy_schedule_id: null } })
  w.vm.markSlot(DateTime.now().setZone('Asia/Shanghai').toISODate()!, memberA.id, 600); await flushPromises()
  expect(w.vm.write.locked.value).toBe(true)
  const first = api.rpc.mock.calls.find(x => x[0] === 'space_save_schedule')![1]
  await w.vm.write.retry(); await flushPromises()
  const saves = api.rpc.mock.calls.filter(x => x[0] === 'space_save_schedule'); expect(saves).toHaveLength(2); expect(saves[1]![1]).toEqual(first)
})

it('在对应成员时间列拖选会直接保存该成员的完整记录', async () => {
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const lane = w.findAll('.time-lane')[1]!
  Object.defineProperty(lane.element, 'setPointerCapture', { value: vi.fn() })
  Object.defineProperty(lane.element, 'getBoundingClientRect', { value: () => ({ top: 0, height: 1536, left: 0, right: 100, bottom: 1536, width: 100 }) })
  await lane.trigger('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientY: 640 })
  await lane.trigger('pointermove', { pointerId: 1, pointerType: 'mouse', clientY: 704 })
  await lane.trigger('pointerup', { pointerId: 1, pointerType: 'mouse', clientY: 704 }); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_save_schedule', expect.objectContaining({ p_member: memberB.id, p_end: expect.any(String), p_title: '' }))
})

it('跨日结束记录先显示确认，不会静默保存，并明确显示日期', async () => {
  const w = setup(); await flushPromises()
  const today = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  w.vm.markSlot(today.toISODate()!, memberA.id, 600); await flushPromises()
  const before = api.rpc.mock.calls.filter(call => call[0] === 'space_save_schedule').length
  w.vm.markSlot(today.plus({ days: 1 }).toISODate()!, memberA.id, 660); await flushPromises()
  expect(api.rpc.mock.calls.filter(call => call[0] === 'space_save_schedule')).toHaveLength(before)
  expect(w.vm.confirmCrossDay).toBe(true)
  expect(w.vm.form?.id).toBe(rows[0]!.id)
  expect(w.vm.rangeLabel({ ...rows[0]!, ends_at: today.plus({ days: 1, hours: 11 }).toISO()! })).toContain(today.plus({ days: 1 }).toFormat('M/d'))
  w.vm.closeForm()
  expect(rows[0]!.ends_at).toBeNull()
})

it('进行中的记录只显示短标记，不随当前时间拉长，跨周仍可找回', async () => {
  const now = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  rows = [{ id: 'running', title: '', starts_at: now.minus({ days: 10 }).plus({ hours: 8 }).toISO()!, ends_at: null, member_id: memberA.id, created_by: memberA.id, version: 1, legacy_schedule_id: null }]
  const w = setup(); await flushPromises()
  const startDay = DateTime.fromISO(rows[0]!.starts_at).setZone('Asia/Shanghai').startOf('day')
  expect(w.vm.eventStyle(rows[0]!, startDay).height).toBe('24px')
  expect(w.vm.itemsFor(startDay.plus({ days: 1 }), memberA.id)).toHaveLength(0)
  expect(w.vm.runningRecords.map(record => record.id)).toContain('running')
})

it('双击直接编辑事项并保留原时间，叉号删除对应记录', async () => {
  const day = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  rows = [{ id: 'edit-me', title: '阅读', starts_at: day.plus({ hours: 10, seconds: 23 }).toISO()!, ends_at: day.plus({ hours: 11, seconds: 42 }).toISO()!, member_id: memberA.id, created_by: memberA.id, version: 1, legacy_schedule_id: null }]
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  await w.get('.time-event').trigger('dblclick')
  expect(w.find('[role="dialog"]').exists()).toBe(false)
  const input = w.get('.time-event-title-input')
  expect((input.element as HTMLInputElement).value).toBe('阅读')
  await input.setValue('写作')
  await input.trigger('keydown.enter')
  await flushPromises()
  expect(rows[0]!.title).toBe('写作')
  expect(DateTime.fromISO(rows[0]!.starts_at).second).toBe(23)
  expect(DateTime.fromISO(rows[0]!.ends_at!).second).toBe(42)
  expect(rows[0]!.member_id).toBe(memberA.id)
  await w.get('.time-event').trigger('dblclick')
  await w.get('.time-event-delete').trigger('click')
  await flushPromises()
  expect(rows).toHaveLength(0)
})

it('拖选时按住 Shift 精确到分钟，松开鼠标保存该时间', async () => {
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const lane = w.findAll('.time-lane')[0]!
  Object.defineProperty(lane.element, 'setPointerCapture', { value: vi.fn() })
  Object.defineProperty(lane.element, 'getBoundingClientRect', { value: () => ({ top: 0, height: 1536, left: 0, right: 100, bottom: 1536, width: 100 }) })
  await lane.trigger('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientY: 640 })
  await lane.trigger('pointermove', { pointerId: 1, pointerType: 'mouse', clientY: 704 })
  await lane.trigger('pointermove', { pointerId: 1, pointerType: 'mouse', clientY: 704, shiftKey: true })
  await lane.trigger('pointermove', { pointerId: 1, pointerType: 'mouse', clientY: 713, shiftKey: true })
  await lane.trigger('pointerup', { pointerId: 1, pointerType: 'mouse', clientY: 713, shiftKey: true }); await flushPromises()
  const call = api.rpc.mock.calls.find(x => x[0] === 'space_save_schedule')!
  expect(DateTime.fromISO(call[1].p_start).setZone('Asia/Shanghai').toFormat('HH:mm')).toBe('10:00')
  expect(DateTime.fromISO(call[1].p_end).setZone('Asia/Shanghai').toFormat('HH:mm')).toBe('11:03')
})

it('拖动记录边界时原位实时预览，取消后恢复且不保存', async () => {
  const day = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  rows = [{ id: 'resize-me', title: '阅读', starts_at: day.plus({ hours: 10 }).toISO()!, ends_at: day.plus({ hours: 11 }).toISO()!, member_id: memberA.id, created_by: memberA.id, version: 1, legacy_schedule_id: null }]
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const position = w.get('.time-event-position'), handle = w.get('.time-resize.bottom')
  const lane = handle.element.closest('.time-lane')!
  const initialHeight = position.attributes('style')
  Object.defineProperty(handle.element, 'setPointerCapture', { value: vi.fn() })
  Object.defineProperty(lane, 'getBoundingClientRect', { value: () => ({ top: 0, height: 1536, left: 0, right: 100, bottom: 1536, width: 100 }) })
  await handle.trigger('pointerdown', { button: 0, pointerId: 5, pointerType: 'mouse', clientY: 704 })
  await handle.trigger('pointermove', { pointerId: 5, pointerType: 'mouse', clientY: 768 })
  expect(w.get('.time-range').text()).toBe('10:00–12:00')
  expect(position.attributes('style')).not.toBe(initialHeight)
  expect(api.rpc.mock.calls.some(call => call[0] === 'space_save_schedule')).toBe(false)
  await handle.trigger('pointercancel', { pointerId: 5 })
  expect(w.get('.time-range').text()).toBe('10:00–11:00')
  expect(position.attributes('style')).toBe(initialHeight)
})

it('Ctrl 滚轮围绕指针缩放时间轴和日程块，普通滚轮不拦截', async () => {
  const day = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  rows = [{ id: 'zoom-me', title: '阅读', starts_at: day.plus({ hours: 10 }).toISO()!, ends_at: day.plus({ hours: 11 }).toISO()!, member_id: memberA.id, created_by: memberA.id, version: 1, legacy_schedule_id: null }]
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const scroll = w.get('.time-scroll').element as HTMLElement, header = w.get('.time-grid-head').element as HTMLElement
  Object.defineProperty(scroll, 'clientHeight', { value: 500 })
  Object.defineProperty(header, 'offsetHeight', { value: 60 })
  Object.defineProperty(scroll, 'getBoundingClientRect', { value: () => ({ top: 100, height: 500 }) })
  scroll.scrollTop = 200
  const position = w.get('.time-event-position')
  const previousHeight = parseFloat((position.element as HTMLElement).style.height)
  const wheel = (deltaY: number, ctrlKey: boolean) => Object.assign(new Event('wheel', { bubbles: true, cancelable: true }), { deltaY, deltaMode: 0, ctrlKey, clientY: 300 })
  const plain = wheel(-100, false)
  scroll.dispatchEvent(plain)
  expect(plain.defaultPrevented).toBe(false)
  const event = wheel(-100, true)
  scroll.dispatchEvent(event); await flushPromises()
  const newHeight = parseFloat((position.element as HTMLElement).style.height)
  expect(event.defaultPrevented).toBe(true)
  expect(newHeight).toBeGreaterThan(previousHeight)
  expect(scroll.scrollTop).toBeCloseTo((200 + 200 - 68) * newHeight / previousHeight - 200 + 68, 3)
  const shrink = wheel(100, true)
  scroll.dispatchEvent(shrink); await flushPromises()
  expect(parseFloat((position.element as HTMLElement).style.height)).toBeCloseTo(previousHeight, 3)
  await w.findAll('button').find(button => button.text() === '全览')!.trigger('click'); await flushPromises()
  const fitHeight = (500 - 60 - 20) / 14
  expect(parseFloat((position.element as HTMLElement).style.height)).toBeCloseTo(fitHeight, 3)
  expect(scroll.scrollTop).toBeCloseTo(8 * fitHeight, 3)
})

it('Ctrl+Z 依次撤销创建、修改与删除，输入框使用自身撤销', async () => {
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const lane = w.findAll('.time-lane')[0]!
  Object.defineProperty(lane.element, 'setPointerCapture', { value: vi.fn() })
  Object.defineProperty(lane.element, 'getBoundingClientRect', { value: () => ({ top: 0, height: 1536 }) })
  await lane.trigger('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientY: 640 })
  await lane.trigger('pointermove', { pointerId: 1, pointerType: 'mouse', clientY: 704 })
  await lane.trigger('pointerup', { pointerId: 1, pointerType: 'mouse', clientY: 704 }); await flushPromises()
  expect(rows).toHaveLength(1)
  await w.get('.time-event').trigger('dblclick')
  const input = w.get('.time-event-title-input')
  await input.setValue('阅读')
  const typingUndo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
  input.element.dispatchEvent(typingUndo); await flushPromises()
  expect(typingUndo.defaultPrevented).toBe(false)
  await input.trigger('keydown.enter'); await flushPromises()
  expect(rows[0]!.title).toBe('阅读')
  await w.get('.time-event').trigger('dblclick')
  await w.get('.time-event-delete').trigger('click'); await flushPromises()
  expect(rows).toHaveLength(0)
  const undo = async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); await flushPromises() }
  await undo(); expect(rows[0]!.title).toBe('阅读')
  await undo(); expect(rows[0]!.title).toBe('')
  await undo(); expect(rows).toHaveLength(0)
})

it('短记录保留完整信息用于悬停与辅助阅读', async () => {
  const day = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  rows = [{ id: 'brief', title: '复习', starts_at: day.plus({ hours: 10 }).toISO()!, ends_at: day.plus({ hours: 10, minutes: 5 }).toISO()!, member_id: memberA.id, created_by: memberA.id, version: 1, legacy_schedule_id: null }]
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const event = w.get('.time-event')
  expect(event.classes()).toContain('compact')
  expect(event.attributes('title')).toBeUndefined()
  await w.get('.time-event-position').trigger('mouseenter')
  expect(document.body.querySelector('.time-detail')?.textContent).toContain('复习')
  expect(document.body.querySelector('.time-detail')?.textContent).toContain('10:00–10:05')
  expect(event.attributes('aria-label')).toContain('10:00–10:05')
  expect(event.attributes('aria-label')).toContain('5 分钟')
})

it('短记录优先显示事项名称，进行中入口使用成员颜色并高亮定位', async () => {
  const day = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  rows = [
    { id: 'short-named', title: '看书', starts_at: day.plus({ hours: 10 }).toISO()!, ends_at: day.plus({ hours: 10, minutes: 20 }).toISO()!, member_id: memberB.id, created_by: memberA.id, version: 1, legacy_schedule_id: null },
    { id: 'active-b', title: '', starts_at: day.plus({ hours: 11 }).toISO()!, ends_at: null, member_id: memberB.id, created_by: memberA.id, version: 1, legacy_schedule_id: null },
  ]
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const named = w.get('[data-record-id="short-named"] .time-range')
  expect(named.text()).toBe('看书')
  const running = w.get('.time-running-list button')
  expect(running.text()).toBe(memberB.nickname + ' · 11:00 · 进行中')
  expect(running.attributes('style')).toContain('#526eaa')
  await running.trigger('click'); await flushPromises()
  expect(w.get('[data-record-id="active-b"]').classes()).toContain('highlighted')
})

it('内容完整时不显示悬停详情，空间不足时显示且不重复成员名', async () => {
  const day = DateTime.now().setZone('Asia/Shanghai').startOf('day')
  rows = [{ id: 'enough-room', title: '阅读', starts_at: day.plus({ hours: 10 }).toISO()!, ends_at: day.plus({ hours: 12 }).toISO()!, member_id: memberA.id, created_by: memberA.id, version: 1, legacy_schedule_id: null }]
  const w = mount(TimeRecords, { props: { space, role: memberA, active: true } }); wrappers.push(w); await flushPromises()
  const position = w.get('.time-event-position'), content = w.get('.time-event').element as HTMLElement
  Object.defineProperty(content, 'clientHeight', { configurable: true, value: 100 })
  Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 100 })
  for (const child of Array.from(content.children)) {
    Object.defineProperty(child, 'clientWidth', { configurable: true, value: 100 })
    Object.defineProperty(child, 'scrollWidth', { configurable: true, value: 100 })
    Object.defineProperty(child, 'clientHeight', { configurable: true, value: 15 })
    Object.defineProperty(child, 'scrollHeight', { configurable: true, value: 15 })
  }
  await position.trigger('mouseenter')
  expect(document.body.querySelector('.time-detail')).toBeNull()
  Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 120 })
  await position.trigger('mouseenter')
  const detail = document.body.querySelector('.time-detail')!
  expect(detail.textContent).toContain('阅读')
  expect(detail.textContent).toContain('10:00–12:00')
  expect(detail.textContent).not.toContain(memberA.nickname)
})
