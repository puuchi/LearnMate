// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ReviewCard from '../src/features/review/ReviewCard.vue'
import { item } from './helpers'

const wrappers: ReturnType<typeof mount>[] = []
function card() {
  const wrapper = mount(ReviewCard, { props: { item: item('q1', { title: '事务是什么？', answer_markdown: '**答案一**' }), learnerName: '小玲', busy: false, uncertain: false } })
  wrappers.push(wrapper); return wrapper
}
afterEach(() => wrappers.splice(0).forEach(w => w.unmount()))
it('显示答题角色，翻答案后才能评价', async () => {
  const w = card()
  expect(w.find('.card-top').text()).toContain('答题人：小玲')
  expect(w.find('.answer').exists()).toBe(false)
  expect(w.find('.ratings .primary').attributes('disabled')).toBeDefined()
  await w.find('.answer-cover button').trigger('click')
  expect(w.find('.answer').text()).toBe('答案一')
  await w.find('.ratings .primary').trigger('click')
  expect(w.emitted('rate')).toEqual([['mastered']])
})
it('新题和题目版本变化都折起答案', async () => {
  const w = card()
  await w.find('.answer-cover button').trigger('click')
  await w.setProps({ item: item('q2') })
  expect(w.find('.answer').exists()).toBe(false)
  await w.find('.answer-cover button').trigger('click')
  await w.setProps({ item: item('q2', { question_version: 2 }) })
  expect(w.find('.answer').exists()).toBe(false)
})
it('保存结果不明时保留答案、禁止新评价与跳过', async () => {
  const w = card()
  await w.find('.answer-cover button').trigger('click')
  await w.setProps({ uncertain: true })
  expect(w.find('.answer').text()).toBe('答案一')
  expect(w.find('.ratings .primary').attributes('disabled')).toBeDefined()
  expect(w.find('.card-actions .text-button').attributes('disabled')).toBeDefined()
})
it('输入框和已卸载的题卡不响应键盘评价', async () => {
  const w = card()
  await w.find('.answer-cover button').trigger('click')
  const input = document.createElement('input'); document.body.append(input)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))
  expect(w.emitted('rate')).toBeUndefined(); input.remove()
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))
  expect(w.emitted('rate')).toBeUndefined()
})
