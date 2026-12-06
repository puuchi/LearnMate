import { describe, expect, it } from 'vitest'
import { makeQueue, orderedItems, reconcileQueue, shanghaiDate } from '../src/features/review/queue'
import { item } from './helpers'

describe('统一题单', () => {
  it('稍后再练、巩固、逾期、到期、新学顺序', () => {
    const items = [item('new', { reason: 'new' }), item('due'), item('overdue', { reason: 'overdue' }), item('reinforce', { reinforcement: true }), item('again', { reason: 'again' })]
    expect(orderedItems(items).map(i => i.question_id)).toEqual(['again', 'reinforce', 'overdue', 'due', 'new'])
    expect(makeQueue(items, false, 'new')).toEqual(['new', 'reinforce', 'overdue', 'due'])
    expect(makeQueue(items, true, undefined, ['again'])).toEqual(['again'])
  })
  it('随机只改变顺序，一轮无重复且排除完成题', () => {
    expect(makeQueue([item('a'), item('b'), item('c'), item('done', { pending: false, can_start: false })], true, undefined, undefined, () => 0)).toEqual(['b', 'c', 'a'])
  })
  it('未练题不默认进入待做，但能手选或多选随机', () => {
    const items = [item('due'), item('unlearned', { pending: false, learned: false, version: 0, reason: 'unlearned' })]
    expect(makeQueue(items)).toEqual(['due'])
    expect(makeQueue(items, false, 'unlearned')).toEqual(['unlearned', 'due'])
    expect(makeQueue(items, true, undefined, ['unlearned'])).toEqual(['unlearned'])
  })
  it('多选不带入未选题，不强行加入不合格题', () => {
    expect(makeQueue([item('a'), item('b'), item('done', { can_start: false })], false, undefined, ['a', 'done'])).toEqual(['a'])
    expect(makeQueue([], true)).toEqual([])
  })
  it('刷新只删除失效题，不追加已跳过题', () => {
    expect(reconcileQueue(['b', 'a'], [item('a'), item('b', { can_start: false }), item('skipped')])).toEqual(['a'])
  })
  it('按上海午夜跨日', () => {
    expect(shanghaiDate(new Date('2026-12-04T15:59:59Z'))).toBe('2026-12-04')
    expect(shanghaiDate(new Date('2026-12-04T16:00:00Z'))).toBe('2026-12-05')
  })
})
