// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import App from '../src/App.vue'
import { memberA, memberB, memberC, space } from './helpers'

const api = vi.hoisted(() => ({ rpc: vi.fn(), getSession: vi.fn(), anonymous: vi.fn(), signOut: vi.fn(), listener: null as null | ((event: string) => void) }))
vi.mock('../src/lib/supabase', () => ({
  errorMessage: (e: { message?: string }) => e.message || String(e), rpc: api.rpc,
  supabase: { auth: { getSession: api.getSession, signInAnonymously: api.anonymous, signOut: api.signOut,
    onAuthStateChange: (listener: (event: string) => void) => { api.listener = listener; return { data: { subscription: { unsubscribe: vi.fn() } } } },
  } },
}))
vi.mock('../src/Workspace.vue', () => ({ default: {
  name: 'Workspace', props: ['space', 'role', 'initialPage'], emits: ['switchRole', 'busy', 'pageChange'],
  template: '<div class="chosen">{{ role.nickname }}</div>',
} }))
const wrappers: ReturnType<typeof mount>[] = []
beforeEach(async () => {
  api.listener = null
  localStorage.clear(); history.replaceState({}, '', '/#space=test-private-key-that-is-not-stored')
  // happy-dom 的历史地址事件可能延后派发；先清空它们，再挂载本次应用。
  await flushPromises()
  api.rpc.mockReset().mockResolvedValue(space)
  api.getSession.mockReset().mockResolvedValue({ data: { session: null }, error: null })
  api.anonymous.mockReset().mockResolvedValue({ error: null })
  api.signOut.mockReset().mockResolvedValue({ error: null })
  api.listener = null
})
afterEach(() => { wrappers.splice(0).forEach(w => w.unmount()); localStorage.clear(); history.replaceState({}, '', '/') })
function app() { const w = mount(App); wrappers.push(w); return w }
it('私密链接自动授权并选择首位成员', async () => {
  const w = app(); await flushPromises()
  expect(api.anonymous).toHaveBeenCalledOnce()
  expect(api.rpc).toHaveBeenCalledWith('space_open', { p_key: 'test-private-key-that-is-not-stored' })
  expect(w.findAll('input')).toHaveLength(0)
  expect(w.find('.chosen').text()).toBe('小玲')
  expect(localStorage.getItem(`duo.role.${space.id}`)).toBe(memberA.id)
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain('test-private-key-that-is-not-stored')
})
it('本设备角色切换，写入未确认时拒绝切人', async () => {
  const w = app(); await flushPromises()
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
  expect(w.get('.chosen').text()).toBe(memberA.nickname)
  w.findComponent({ name: 'Workspace' }).vm.$emit('switchRole', memberC.id); await flushPromises()
  expect(w.get('.chosen').text()).toBe(memberC.nickname)
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  const again = app(); await flushPromises()
  expect(again.get('.chosen').text()).toBe(memberC.nickname)
})

it('恢复旧会话时收到退出事件仍完成匿名重连，不会卡住 loading', async () => {
  api.getSession.mockImplementationOnce(async () => {
    api.listener?.('SIGNED_OUT')
    return { data: { session: null }, error: { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' } }
  })
  const w = app(); await flushPromises()
  expect(api.signOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(api.anonymous).toHaveBeenCalledOnce()
  expect(w.get('.chosen').text()).toBe(memberA.nickname)
  expect(w.text()).not.toContain('正在打开空间')
})

it('恢复失败显示可重试入口，不会一直显示正在打开空间', async () => {
  api.getSession.mockImplementationOnce(async () => {
    api.listener?.('SIGNED_OUT')
    return { data: { session: null }, error: { code: 'session_not_found' } }
  })
  api.anonymous.mockResolvedValueOnce({ error: { message: '暂时无法连接' } })
  const w = app(); await flushPromises()
  expect(w.text()).toContain('暂时无法连接')
  expect(w.findAll('button').some(b => b.text() === '重新连接')).toBe(true)
  expect(w.text()).not.toContain('正在打开空间')
})

it('切换成员后保留当前题库页面上下文', async () => {
  const w = app(); await flushPromises()
  let child = w.findComponent({ name: 'Workspace' })
  child.vm.$emit('pageChange', 'library'); await flushPromises()
  child.vm.$emit('switchRole', memberB.id); await flushPromises()
  child = w.findComponent({ name: 'Workspace' })
  expect(child.props('role').id).toBe(memberB.id)
  expect(child.props('initialPage')).toBe('library')
})

it('保存的成员已不存在时自动选择当前第一位', async () => {
  localStorage.setItem(`duo.role.${space.id}`, 'removed-member')
  const w = app(); await flushPromises()
  expect(w.get('.chosen').text()).toBe(memberA.nickname)
  expect(localStorage.getItem(`duo.role.${space.id}`)).toBe(memberA.id)
})

it('刷新后恢复当前空间上次页面，异常值回退复习', async () => {
  const w = app(); await flushPromises()
  w.findComponent({ name: 'Workspace' }).vm.$emit('pageChange', 'calendar'); await flushPromises()
  expect(localStorage.getItem(`duo.page.${space.id}`)).toBe('calendar')
  w.unmount(); wrappers.splice(wrappers.indexOf(w), 1)
  const reloaded = app(); await flushPromises()
  expect(reloaded.findComponent({ name: 'Workspace' }).props('initialPage')).toBe('calendar')
  reloaded.unmount(); wrappers.splice(wrappers.indexOf(reloaded), 1)
  localStorage.setItem(`duo.page.${space.id}`, 'unknown')
  const invalid = app(); await flushPromises()
  expect(invalid.findComponent({ name: 'Workspace' }).props('initialPage')).toBe('review')
})
