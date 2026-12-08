// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import Workspace from '../src/Workspace.vue'
import type { Today } from '../src/lib/types'
import { item, memberA, memberB, memberC, space } from './helpers'
const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ rpc: api.rpc, errorMessage: (e: { message?: string }) => e.message || String(e), isUncertain: (e: { code?: string }) => !e.code }))
let today: Today
const wrappers: ReturnType<typeof mount>[] = []
function workspace(role = memberA, members = space.members) { const w = mount(Workspace, { props: { space: { ...space, members }, role } }); wrappers.push(w); return w }
function read(args: Record<string, unknown>) {
  return { ...structuredClone(today), role_id: args.p_role, source_id: args.p_source ?? null,
    items: structuredClone(today.items.filter(i => i.is_trial === (args.p_scope === 'trial') && (!args.p_source || i.uploaded_by.includes(String(args.p_source))) && (!args.p_tag || i.tags.includes(String(args.p_tag))))) }
}
const button = (w: ReturnType<typeof mount>, text: string) => w.findAll('button').find(b => b.text().includes(text))!
function standard(name: string, args: Record<string, unknown>) { return name === 'space_question_order' ? { ids: [], version: 0 } : name === 'space_tags' ? [] : name === 'space_today' ? read(args) : { record_id: 'r1', due_date: '2026-12-05', version: 2, is_trial: false } }
beforeEach(() => {
  today = { business_date: '2026-12-04', role_id: memberA.id, source_id: null, items: [item()], last_review: null }
  api.rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => standard(name, args))
})
afterEach(() => wrappers.splice(0).forEach(w => w.unmount()))
it('不确定评价保留卡片及再问选择，原请求确认后才换题', async () => {
  const w = workspace(); await flushPromises()
  await button(w, '看答案').trigger('click')
  await w.get('.review-card input[type="checkbox"]').setValue(true)
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => { if (name === 'space_submit') throw new TypeError('Failed to fetch'); return standard(name, args) })
  await w.get('[data-rating="mastered"]').trigger('click'); await flushPromises()
  expect(w.get('.answer').text()).toBe('答案')
  expect(w.get('.role-switch button').attributes('disabled')).toBeDefined()
  const request = api.rpc.mock.calls.find(call => call[0] === 'space_submit')![1]
  expect(request).toMatchObject({ p_role: memberA.id, p_again: true, p_trial: false })
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'space_submit') { Object.assign(today.items[0]!, { pending: false, can_start: true, completed_today: true, reason: 'again', practice_again_on: today.business_date }); today.last_review = { record_id: 'r1', question_id: 'q1', version: 2 }; return { record_id: 'r1', due_date: '2026-12-05', version: 2 } }
    return standard(name, args)
  })
  await button(w, '重试保存').trigger('click'); await flushPromises()
  const calls = api.rpc.mock.calls.filter(call => call[0] === 'space_submit')
  expect(calls).toHaveLength(2); expect(calls[1]![1]).toEqual(request)
  expect(w.find('.review-card').exists()).toBe(false)
  expect(w.findAll('.queue-chip.again-chip')).toHaveLength(1)
  expect(w.text()).toContain('继续再问')
})
it('正式清单汇总已加入的他人题且不改变答题人', async () => {
  today.items.push(item('partner-question', { uploaded_by: [memberB.id], tags: ['操作系统'] }))
  const w = workspace(); await flushPromises()
  expect(w.findAll('.queue-row')).toHaveLength(2)
  expect(api.rpc).toHaveBeenCalledWith('space_today', { p_space: space.id, p_role: memberA.id, p_source: null, p_scope: 'learning', p_tag: null })
  expect(api.rpc.mock.calls.some(call => !['space_today', 'space_tags', 'space_question_order'].includes(call[0]))).toBe(false)
  await w.findAll('.queue-open').find(b => b.text() === 'partner-question')!.trigger('click'); await flushPromises()
  expect(w.get('.review-card').attributes('aria-label')).toContain('小玲')
  expect(w.get('.review-card h2').text()).toBe('partner-question')
})
it('顺序和随机换题不写评价', async () => {
  today.items = [item('a', { title: '第一题' }), item('b', { title: '第二题' })]
  const w = workspace(); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('第一题')
  await w.get('.next-action').trigger('click'); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('第二题')
  await w.get('.mode-action').trigger('click')
  expect(w.get('.mode-action').attributes('aria-pressed')).toBe('true')
  await w.get('.next-action').trigger('click'); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('第一题')
  expect(api.rpc.mock.calls.some(call => call[0] === 'space_submit')).toBe(false)
})
it('旧角色写入迟到不污染新角色页面', async () => {
  let finish!: (value: unknown) => void
  const w = workspace(); await flushPromises()
  await button(w, '看答案').trigger('click')
  api.rpc.mockImplementation((name: string, args: Record<string, unknown>) => name === 'space_submit' ? new Promise(resolve => { finish = resolve }) : Promise.resolve(standard(name, args)))
  await w.get('[data-rating="mastered"]').trigger('click')
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  today.items = [item('小陈自己的题', { uploaded_by: [memberB.id] })]
  const next = workspace(memberB); await flushPromises()
  finish({ record_id: 'old', due_date: '2026-12-05', version: 2 }); await flushPromises()
  expect(next.get('.review-card').attributes('aria-label')).toContain('小陈'); expect(next.text()).not.toContain('已保存')
})
it('第三成员可被选中并读取、评价无答案题', async () => {
  today.items = [item('第三成员题', { uploaded_by: [memberC.id], answer_markdown: '' })]
  const w = workspace(memberC, [memberA, memberB, memberC]); await flushPromises()
  expect(w.findAll('.role-switch button')).toHaveLength(3)
  await w.get('[data-rating="mastered"]').trigger('click'); await flushPromises()
  expect(api.rpc.mock.calls.find(call => call[0] === 'space_submit')![1].p_role).toBe(memberC.id)
})

it('回到页面时重新读取最新题单', async () => {
  const w = workspace(); await flushPromises()
  today.items.push(item('new-question'))
  window.dispatchEvent(new Event('focus')); await flushPromises()
  expect(w.findAll('.queue-row')).toHaveLength(2)
})

it('打开即有题；搜索和状态筛选不打断正在阅读的题', async () => {
  today.items = [item('a', { title: '索引', tags: ['MySQL'] }), item('b', { title: '缓存', tags: ['Redis'], completed_today: true, pending: false, can_start: true, reason: 'again', practice_again_on: today.business_date, stage: 4 })]
  const w = workspace(); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('索引')
  expect(w.findAll('button').some(b => b.text().includes('开始复习'))).toBe(false)
  await button(w, '看答案').trigger('click')
  const againFilter = w.get('.count-filters').findAll('button').find(b => b.text().startsWith('复答'))!
  await againFilter.trigger('click')
  expect(w.findAll('.queue-row')).toHaveLength(1)
  expect(w.find('.queue-row .is-done').exists()).toBe(true)
  expect(w.find('.queue-row .again-chip').exists()).toBe(true)
  expect(w.get('.review-card h2').text()).toBe('索引')
  expect(w.get('.answer').text()).toBe('答案')
  await w.get('[aria-label="搜索题目"]').setValue('不存在')
  expect(w.findAll('.queue-row')).toHaveLength(0)
  expect(w.get('.review-card h2').text()).toBe('索引')
  expect(api.rpc.mock.calls.every(call => ['space_today', 'space_tags', 'space_question_order'].includes(call[0]))).toBe(true)
})

it('评价后下一题就绪；撤销恢复原题和已展开答案，完成标记与档位由回执刷新', async () => {
  today.items = [item('a', { title: '第一题', stage: 4 }), item('b', { title: '第二题' })]
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'space_submit') {
      Object.assign(today.items[0]!, { completed_today: true, pending: false, can_start: false, stage: 5, latest_record_id: 'saved', version: 2 })
      today.last_review = { record_id: 'saved', question_id: 'a', version: 2 }
      return { record_id: 'saved', due_date: '2026-12-19', version: 2 }
    }
    if (name === 'space_undo') {
      Object.assign(today.items[0]!, { completed_today: false, pending: true, can_start: true, stage: 4 })
      today.last_review = null
      return { due_date: today.business_date, version: 3 }
    }
    return standard(name, args)
  })
  const w = workspace(); await flushPromises()
  await button(w, '看答案').trigger('click')
  await w.get('[data-rating="mastered"]').trigger('click'); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('第二题')
  expect(w.find('[aria-label="撤销本题评价"]').exists()).toBe(false)
  await w.findAll('.queue-row button').find(b => b.text().includes('第一题'))!.trigger('click'); await flushPromises()
  await w.get('[aria-label="撤销本题评价"]').trigger('click'); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('第一题')
  expect(w.get('.queue-row .stage-chip').text()).toBe('4')
  expect(w.get('.answer').text()).toBe('答案')
  expect(w.findAll('.queue-row .is-done')).toHaveLength(0)
})

it('撤销当前题的最新评价，不撤销另一道最近评价的题', async () => {
  today.items = [item('a', { completed_today: true, pending: false, can_start: false, latest_record_id: 'record-a', version: 4 }), item('b', { completed_today: true, pending: false, can_start: false, latest_record_id: 'record-b', version: 7 })]
  today.last_review = { record_id: 'record-b', question_id: 'b', version: 7 }
  const w = workspace(); await flushPromises()
  await w.findAll('.queue-row button').find(b => b.text().includes('a'))!.trigger('click'); await flushPromises()
  await w.get('[aria-label="撤销本题评价"]').trigger('click'); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_undo', expect.objectContaining({ p_record_id: 'record-a', p_expected_version: 4 }))
})

it('标签与题目状态可组合筛选和取消，不切换当前题', async () => {
  today.items = [item('a', { title: '当前题', tags: ['网络'], reason: 'new' }), item('b', { title: '另一道网络题', tags: ['网络'], reason: 'overdue' }), item('c', { title: '其他题', tags: ['数据库'], reason: 'new' })]
  const w = workspace(); await flushPromises()
  const before = w.get('.review-card h2').text()
  await w.findAll('[aria-label="按标签筛选：网络"]')[0]!.trigger('click')
  expect(w.findAll('.queue-row')).toHaveLength(2)
  await w.findAll('[aria-label="按状态筛选：新加入"]')[0]!.trigger('click')
  expect(w.findAll('.queue-row')).toHaveLength(1)
  expect(w.get('.review-card h2').text()).toBe(before)
  expect(w.get('.active-filters').text()).toContain('网络')
  await w.get('[aria-label="取消状态筛选：新加入"]').trigger('click')
  expect(w.findAll('.queue-row')).toHaveLength(2)
  await w.findAll('[aria-label="取消标签筛选：网络"]')[0]!.trigger('click')
  expect(w.findAll('.queue-row')).toHaveLength(3)
  expect(w.get('.review-card h2').text()).toBe(before)
})

it('多选可跨筛选保留，全选只作用于当前结果，练习限定所选题', async () => {
  today.items = [item('a', { title: '网络一', tags: ['网络'] }), item('b', { title: '网络二', tags: ['网络'] }), item('c', { title: '数据库', tags: ['数据库'] }), item('d', { title: '其他', tags: ['其他'] })]
  const w = workspace(); await flushPromises()
  await button(w, '选择多题').trigger('click')
  await w.findAll('[aria-label="按标签筛选：网络"]')[0]!.trigger('click')
  await w.get('[aria-label="全选当前结果"]').trigger('click')
  expect(w.text()).toContain('已选 2 题')
  await w.findAll('[aria-label="取消标签筛选：网络"]')[0]!.trigger('click')
  await w.get('[aria-label="选择 数据库"]').setValue(true)
  expect(w.text()).toContain('已选 3 题')
  await button(w, '开始练习已选 3 题').trigger('click'); await flushPromises()
  const seen = new Set([w.get('.review-card h2').text()])
  await w.get('.next-action').trigger('click'); await flushPromises(); seen.add(w.get('.review-card h2').text())
  await w.get('.next-action').trigger('click'); await flushPromises(); seen.add(w.get('.review-card h2').text())
  expect(seen).toEqual(new Set(['网络一', '网络二', '数据库']))
})

it('三道选中题全部评价后结束本轮，不自动进入未选题', async () => {
  today.items = [item('a', { title: '题甲' }), item('b', { title: '题乙' }), item('c', { title: '题丙' }), item('d', { title: '未选题' })]
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'space_submit') {
      const target = today.items.find(q => q.question_id === args.p_question)!
      Object.assign(target, { completed_today: true, pending: false, can_start: false, version: target.version + 1, latest_record_id: `r-${target.question_id}` })
      today.last_review = { record_id: target.latest_record_id!, question_id: target.question_id, version: target.version }
      return { record_id: target.latest_record_id, due_date: '2026-12-05', version: target.version }
    }
    return standard(name, args)
  })
  const w = workspace(); await flushPromises()
  await button(w, '选择多题').trigger('click')
  for (const title of ['题甲', '题乙', '题丙']) await w.get(`[aria-label="选择 ${title}"]`).setValue(true)
  await button(w, '开始练习已选 3 题').trigger('click'); await flushPromises()
  const seen = new Set<string>()
  for (let i = 0; i < 3; i++) {
    seen.add(w.get('.review-card h2').text())
    await w.get('[data-rating="mastered"]').trigger('click'); await flushPromises()
  }
  expect(seen).toEqual(new Set(['题甲', '题乙', '题丙']))
  expect(w.find('.review-card').exists()).toBe(false)
  expect(w.text()).toContain('还有 1 题待复习')
  expect(w.text()).toContain('继续复习')
  expect(api.rpc.mock.calls.filter(call => call[0] === 'space_submit').map(call => call[1].p_question)).not.toContain('d')
})

it('点击题卡空白可切题，点击标签只筛选', async () => {
  today.items = [item('a', { title: '第一题', tags: ['网络'] }), item('b', { title: '第二题', tags: ['数据库'] })]
  const w = workspace(); await flushPromises()
  await w.findAll('.queue-item')[1]!.trigger('click'); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('第二题')
  await w.get('[aria-label="按标签筛选：网络"]').trigger('click'); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('第二题')
  expect(w.findAll('.queue-row')).toHaveLength(1)
})

it('拖动复习题后保存成员顺序，并让顺序模式下一题按新顺序出现', async () => {
  today.items = [item('a'), item('b'), item('c')]
  let saved: string[] = []
  api.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'space_question_order') return { ids: saved, version: saved.length ? 1 : 0 }
    if (name === 'space_save_question_order') { saved = args.p_ids as string[]; return { ids: saved, version: 1 } }
    return standard(name, args)
  })
  const w = workspace(); await flushPromises()
  const rows = w.findAll('.queue-row')
  Object.defineProperty(rows[1]!.element, 'getBoundingClientRect', { value: () => ({ top: 0, height: 20 }) })
  await rows[2]!.trigger('dragstart')
  await rows[1]!.trigger('dragover', { clientY: 0 })
  await rows[1]!.trigger('drop', { clientY: 0 }); await flushPromises()
  expect(saved).toEqual(['a', 'c', 'b'])
  expect(w.findAll('.queue-open').map(x => x.text())).toEqual(['a', 'c', 'b'])
  await w.get('.next-action').trigger('click'); await flushPromises()
  expect(w.get('.review-card h2').text()).toBe('c')
})
