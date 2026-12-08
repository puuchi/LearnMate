// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import NoteConnections from '../src/features/questions/NoteConnections.vue'
import { memberA, memberB, space } from './helpers'
const api = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ rpc: api.rpc, errorMessage: (e: unknown) => String(e), isUncertain: () => false, noteConnectionConfig: (token: string) => JSON.stringify({ url: 'https://backend.test', anonKey: 'public', token }) }))
const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => { wrappers.splice(0).forEach(w => w.unmount()); api.rpc.mockReset() })
function setup() {
  api.rpc.mockImplementation(async (name: string) => name === 'space_note_connections' ? [{ id: 'c', label: '我的电脑', kind: 'obsidian', member_id: memberA.id, revoked: false }, { id: 'partner-c', label: '搭档电脑', kind: 'yuque', member_id: memberB.id, revoked: false }]
    : name === 'space_note_conflicts' ? [{ id: 'conflict', question_id: 'q', question_version: 7, title: '系统题名', answer: '系统答案', incoming_title: '笔记题名', incoming_answer: '笔记答案', duplicate: false, source_url: 'obsidian://open?file=q', member_id: memberA.id, kind: 'obsidian' }, { id: 'partner-conflict', question_id: 'partner-q', question_version: 2, title: '搭档题名', answer: '答案', incoming_title: '搭档的待处理题', incoming_answer: '新答案', duplicate: false, source_url: 'https://www.yuque.com/u/b/d', member_id: memberB.id, kind: 'yuque' }] : { id: 'new' })
  const wrapper = mount(NoteConnections, { props: { space, role: memberA } }); wrappers.push(wrapper); return wrapper
}
it('连接凭据直接绑定当前成员，没有重复的归属选择', async () => {
  const wrapper = setup(); await flushPromises()
  expect(wrapper.findAll('select')).toHaveLength(1)
  expect(wrapper.text()).not.toContain('题目归属')
  await wrapper.get('form').trigger('submit'); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_create_note_connection', expect.objectContaining({ p_member: memberA.id, p_kind: 'obsidian', p_token: expect.stringMatching(/^[a-f0-9]{64}$/), p_request_id: expect.any(String) }))
  expect(wrapper.get('textarea[aria-label="连接配置"]').element).toHaveProperty('value', expect.stringContaining('https://backend.test'))
})
it('连接和待处理只显示当前成员，切换成员后清空旧配置并更换上下文', async () => {
  const wrapper = setup(); await flushPromises()
  expect(wrapper.get('.note-connection-row').text()).toContain('我的电脑')
  expect(wrapper.text()).not.toContain('搭档电脑')
  expect(wrapper.text()).not.toContain('搭档的待处理题')
  expect(wrapper.get('.note-connection-row').text()).not.toContain(memberA.nickname)
  await wrapper.get('form').trigger('submit'); await flushPromises()
  await wrapper.setProps({ role: memberB }); await flushPromises()
  expect(wrapper.find('textarea[aria-label="连接配置"]').exists()).toBe(false)
  expect(wrapper.get('.note-connection-row').text()).toContain('搭档电脑')
  expect(wrapper.text()).not.toContain('我的电脑')
  expect(wrapper.get('.note-conflict').text()).toContain('搭档的待处理题')
  await wrapper.get('form').trigger('submit'); await flushPromises()
  expect(api.rpc).toHaveBeenLastCalledWith('space_note_conflicts', expect.any(Object))
  expect(api.rpc).toHaveBeenCalledWith('space_create_note_connection', expect.objectContaining({ p_member: memberB.id }))
})
it('采用笔记版本传递看到的题目版本，避免并发覆盖', async () => {
  const wrapper = setup(); await flushPromises()
  await wrapper.findAll('button').find(button => button.text() === '采用笔记版本')!.trigger('click'); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_resolve_note_conflict', expect.objectContaining({ p_conflict: 'conflict', p_choice: 'source', p_expected_version: 7 }))
  expect(wrapper.emitted('changed')).toBeTruthy()
})
it('解除连接仅针对指定连接', async () => {
  const wrapper = setup(); await flushPromises()
  await wrapper.findAll('button').find(button => button.text() === '解除连接')!.trigger('click'); await flushPromises()
  expect(api.rpc).toHaveBeenCalledWith('space_revoke_note_connection', { p_space: space.id, p_connection: 'c' })
})
