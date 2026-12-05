import { describe, expect, expectTypeOf, it } from 'vitest'
import { ContractError, decodeRpcResult, rpcContracts, type RpcArgs, type Today } from '../src/lib/types'
import { rpc } from '../src/lib/supabase'
import { item, space } from './helpers'

// 编译负例：vue-tsc 必须拒绝这些调用；测试执行不发送任何网络请求。
function typeChecks() {
  // @ts-expect-error 函数名不是任意字符串
  void rpc('space_typo', {})
  // @ts-expect-error 缺少角色和来源
  void rpc('space_today', { p_space: 'space' })
  // @ts-expect-error 参数名拼错
  void rpc('space_context', { p_space_id: 'space' })
  // @ts-expect-error 结果由函数名确定，不能伪装成题目
  void rpc('space_context', { p_space: 'space' }).then(value => value.answer_markdown)
  // @ts-expect-error 不允许调用者断言任意结果
  void rpc<Today>('space_context', { p_space: 'space' })
  expectTypeOf(rpc('space_today', { p_space: 's', p_role: 'r', p_source: 'r' })).toEqualTypeOf<Promise<Today>>()
}
void typeChecks

const today: Today = { business_date: '2026-12-04', role_id: 'r', source_id: 'r', items: [item()], last_review: null }
describe('可执行 RPC 契约', () => {
  it('完整解码嵌套结构，允许数据库返回额外列但不传播到业务对象', () => {
    expect(decodeRpcResult('space_open', { ...space, invite_hash: 'not-propagated' })).toEqual(space)
    expect(decodeRpcResult('space_today', today)).toEqual(today)
    expect(decodeRpcResult('space_library', [])).toEqual([])
    expect(decodeRpcResult('space_delete_schedule', { deleted: true })).toEqual({ deleted: true })
  })
  it('拒绝缺少字段、错误嵌套类型、未知枚举和空响应', () => {
    expect(() => decodeRpcResult('space_context', { id: 's' })).toThrow(ContractError)
    expect(() => decodeRpcResult('space_today', { ...today, items: [{ ...item(), version: '1' }] })).toThrow('items[0].version')
    expect(() => decodeRpcResult('space_today', { ...today, items: [{ ...item(), reason: 'typo' }] })).toThrow('reason')
    expect(() => decodeRpcResult('space_submit', null)).toThrow(ContractError)
    expect(() => decodeRpcResult('space_delete_schedule', { deleted: false })).toThrow(ContractError)
    expect(() => decodeRpcResult('space_mark_learned', { count: 1.5 })).toThrow(ContractError)
  })
  it('请求 schema 支持显式 null 与导入可选字段，但不接受缺失必填字段', () => {
    const args: RpcArgs<'space_confirm_import'> = { p_space: 's', p_uploader: 'r', p_batch_id: 'b', p_learners: [],
      p_items: [{ id: 'q', title: '题', answer_markdown: '', source: null, action: 'create', expected_version: null }] }
    expect(rpcContracts.space_confirm_import.args.parse(args, 'request').p_items[0]?.source).toBeNull()
    expect(() => rpcContracts.space_today.args.parse({ p_space: 's' }, 'request')).toThrow('p_role')
  })
})
