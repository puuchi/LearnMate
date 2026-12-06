// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import App from '../src/App.vue'
import { memberA, memberB, memberC, space } from './helpers'

const api = vi.hoisted(() => ({ rpc: vi.fn(), getSession: vi.fn(), anonymous: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({
  errorMessage: (e: { message?: string }) => e.message || String(e), rpc: api.rpc,
  supabase: { auth: { getSession: api.getSession, signInAnonymously: api.anonymous,
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
  } },
}))
vi.mock('../src/Workspace.vue', () => ({ default: {
  name: 'Workspace', props: ['space', 'role'], emits: ['switchRole', 'busy'],
  template: '<div class="chosen">{{ role.nickname }}</div>',
} }))
const wrappers: ReturnType<typeof mount>[] = []
beforeEach(() => {
  localStorage.clear(); history.replaceState({}, '', '/#space=test-private-key-that-is-not-stored')
  api.rpc.mockReset().mockResolvedValue(space)
  api.getSession.mockReset().mockResolvedValue({ data: { session: null }, error: null })
  api.anonymous.mockReset().mockResolvedValue({ error: null })
})
afterEach(() => { wrappers.splice(0).forEach(w => w.unmount()); localStorage.clear(); history.replaceState({}, '', '/') })
function app() { const w = mount(App); wrappers.push(w); return w }
it('私密链接自动授权，无账号密码输入，直接选角色', async () => {
  const w = app(); await flushPromises()
  expect(api.anonymous).toHaveBeenCalledOnce()
  expect(api.rpc).toHaveBeenCalledWith('space_open', { p_key: 'test-private-key-that-is-not-stored' })
  expect(w.findAll('input')).toHaveLength(0)
  await w.findAll('button').find(b => b.text() === '小玲')!.trigger('click')
  expect(w.find('.chosen').text()).toBe('小玲')
  expect(localStorage.getItem(`duo.role.${space.id}`)).toBe(memberA.id)
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain('test-private-key-that-is-not-stored')
})
it('本设备角色切换，写入未确认时拒绝切人', async () => {
  const w = app(); await flushPromises()
  await w.findAll('button').find(b => b.text() === '小玲')!.trigger('click')
  let child = w.findComponent({ name: 'Workspace' })
  child.vm.$emit('busy', true); await flushPromises()
  child.vm.$emit('switchRole', memberB.id); await flushPromises()
  expect(w.find('.chosen').text()).toBe('小玲')
  child.vm.$emit('busy', false); child.vm.$emit('switchRole', memberB.id); await flushPromises()
  expect(w.find('.chosen').text()).toBe('小陈')
  expect(localStorage.getItem(`duo.role.${space.id}`)).toBe(memberB.id)
})
it('无链接或历史空间时不创建匿名用户', async () => {
  history.replaceState({}, '', '/')
  const w = app(); await flushPromises()
  expect(api.anonymous).not.toHaveBeenCalled()
  expect(w.text()).toContain('请使用私密空间链接打开')
})

it('三成员空间能进入并选择第三成员，重启恢复该选择', async () => {
  api.rpc.mockResolvedValue({ ...space, members: [memberA, memberB, memberC] })
  const w = app(); await flushPromises()
  expect(w.findAll('.role-picker button')).toHaveLength(3)
  await w.findAll('.role-picker button').find(button => button.text() === memberC.nickname)!.trigger('click')
  expect(w.get('.chosen').text()).toBe(memberC.nickname)
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  const again = app(); await flushPromises()
  expect(again.get('.chosen').text()).toBe(memberC.nickname)
})
