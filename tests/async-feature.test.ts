// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, type Component } from 'vue'
import { asyncFeature } from '../src/lib/asyncFeature'

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks() })
function host(loader: () => Promise<Component>) {
  const Feature = asyncFeature(loader)
  const wrapper = mount(defineComponent({ setup: () => () => h(Feature) }))
  wrappers.push(wrapper)
  return wrapper
}
it('加载中有状态提示，完成后显示业务组件', async () => {
  vi.useFakeTimers()
  let resolve!: (component: Component) => void
  const w = host(() => new Promise<Component>(done => { resolve = done }))
  await vi.advanceTimersByTimeAsync(151); await nextTick()
  expect(w.get('[role="status"]').text()).toContain('正在加载模块')
  resolve({ template: '<div>业务模块已加载</div>' })
  await vi.advanceTimersByTimeAsync(1); await nextTick()
  expect(w.text()).toContain('业务模块已加载')
})
it('chunk 加载失败显示明确提示与主动重载入口，不自动刷新', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const loader = vi.fn().mockRejectedValue(new Error('chunk missing'))
  const w = host(loader)
  await flushPromises()
  expect(w.get('[role="alert"]').text()).toContain('模块加载失败')
  expect(w.text()).toContain('丢失尚未保存的输入')
  expect(w.get('button').text()).toBe('重新加载应用')
  expect(loader).toHaveBeenCalledOnce()
})
it('加载长时间无响应也给出失败出口', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const w = host(() => new Promise<Component>(() => {}))
  await vi.advanceTimersByTimeAsync(15_001); await nextTick()
  expect(w.get('[role="alert"]').text()).toContain('模块加载失败')
})
