import { describe, expect, it } from 'vitest'
import { moveVisible, orderItems } from '../src/lib/questionOrder'
import { makeQueue } from '../src/features/review/queue'
import { item } from './helpers'

describe('题目排序', () => {
  it('筛选后移动只重排可见题目，保留隐藏题的位置', () => {
    expect(moveVisible(['a','hidden','b','c'], ['a','b','c'], 'c','a',false)).toEqual(['c','hidden','a','b'])
    expect(moveVisible(['a','hidden','b','c'], ['a','b','c'], 'a','c',true)).toEqual(['b','hidden','c','a'])
  })
  it('已有顺序之后保留新题，并让顺序练习使用相同次序', () => {
    const rows = [item('a'),item('b'),item('c')]
    expect(orderItems(rows,['b','a'], x => x.question_id).map(x => x.question_id)).toEqual(['b','a','c'])
    expect(makeQueue(rows,false,undefined,undefined,Math.random,['b','a'])).toEqual(['b','a','c'])
  })
})
