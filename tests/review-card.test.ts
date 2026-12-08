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
it('不重复显示答题人，未翻答案也可自评，答案原位展开收起', async () => {
  const w = card()
  expect(w.find('.card-top').text()).not.toContain('小玲')
  expect(w.get('.review-card').attributes('aria-label')).toContain('小玲')
  expect(w.find('.answer').exists()).toBe(false)
  expect(w.find('[data-rating="mastered"]').attributes('disabled')).toBeUndefined()
  await w.find('.answer-toggle').trigger('click')
  expect(w.find('.answer').text()).toBe('答案一')
  await w.find('[data-rating="mastered"]').trigger('click')
  expect(w.emitted('rate')).toEqual([['mastered', false]])
})
it('新题和题目版本变化都折起答案', async () => {
  const w = card()
  await w.find('.answer-toggle').trigger('click')
  await w.setProps({ item: item('q2') })
  expect(w.find('.answer').exists()).toBe(false)
  await w.find('.answer-toggle').trigger('click')
  await w.setProps({ item: item('q2', { question_version: 2 }) })
  expect(w.find('.answer').exists()).toBe(false)
})
it('保存结果不明时保留答案、禁止新评价与换题', async () => {
  const w = card()
  await w.find('.answer-toggle').trigger('click')
  await w.setProps({ uncertain: true })
  expect(w.find('.answer').text()).toBe('答案一')
  expect(w.find('[data-rating="mastered"]').attributes('disabled')).toBeDefined()
  expect(w.find('.next-action').attributes('disabled')).toBeDefined()
})
it('输入框和已卸载的题卡不响应键盘评价', async () => {
  const w = card()
  await w.find('.answer-toggle').trigger('click')
  const input = document.createElement('input'); document.body.append(input)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))
  expect(w.emitted('rate')).toBeUndefined(); input.remove()
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))
  expect(w.emitted('rate')).toBeUndefined()
})

it('未评价题的再答选择随评价提交', async () => {
  const w = card()
  await w.setProps({ item: item('empty', { answer_markdown: '', is_trial: true, learned: false }) })
  expect(w.text()).toContain('暂无参考答案')
  expect(w.find('[data-rating="mastered"]').attributes('disabled')).toBeUndefined()
  await w.get('input[type="checkbox"]').setValue(true)
  expect(w.emitted('again')).toBeUndefined()
  await w.get('[data-rating="mastered"]').trigger('click')
  expect(w.emitted('rate')).toEqual([['mastered', true]])
  await w.setProps({ item: item('another', { answer_markdown: '' }), markedAgain: false })
  expect((w.get('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(false)
})
