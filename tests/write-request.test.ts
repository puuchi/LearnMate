import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, reactive } from 'vue'
import { useWriteRequest } from '../src/lib/useWriteRequest'
import { ContractError } from '../src/lib/types'
import { isUncertain } from '../src/lib/supabase'

interface Command { request: string; ids: string[]; item: { title: string }; revert?: () => void }
const command = (): Command => ({ request: 'stable-request', ids: ['q1'], item: { title: '原题' } })
const scopes: ReturnType<typeof effectScope>[] = []
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { resolve, reject, promise } }
function setup(execute = vi.fn<(value: Command) => Promise<string>>().mockResolvedValue('saved')) {
  const hooks = { execute, onAttempt: vi.fn(), onSuccess: vi.fn(), onRejected: vi.fn(), onUncertain: vi.fn(), onEffectError: vi.fn() }
  const scope = effectScope(); scopes.push(scope)
  const write = scope.run(() => useWriteRequest<Command, string>(hooks))!
  return { write, hooks, scope }
}
afterEach(() => scopes.splice(0).forEach(scope => scope.stop()))

describe('局部写入生命周期', () => {
  it('复制冻结嵌套 reactive 数据；未知结果期间不能用新请求覆盖；重试原对象', async () => {
    const { write, hooks } = setup(vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue('saved'))
    const original = reactive(command()); original.revert = vi.fn()
    await write.start(original)
    const frozen = hooks.execute.mock.calls[0]![0]
    original.ids.push('q2'); original.item.title = '已改'
    expect(Object.isFrozen(frozen)).toBe(true)
    expect(Object.isFrozen(frozen.ids)).toBe(true)
    expect(frozen.ids).toEqual(['q1']); expect(frozen.item.title).toBe('原题')
    expect(frozen.revert).toBe(original.revert)
    expect(write.busy.value).toBe(false); expect(write.locked.value).toBe(true)
    await write.start({ ...command(), request: 'other-request' })
    expect(hooks.execute).toHaveBeenCalledTimes(1)
    await write.retry()
    expect(hooks.execute.mock.calls[1]![0]).toBe(frozen)
    expect(write.pending.value).toBeNull(); expect(write.locked.value).toBe(false)
    expect(hooks.onSuccess).toHaveBeenCalledOnce()
  })
  it('明确拒绝清除待重试请求，交给模块决定回弹和刷新', async () => {
    const error = { code: 'P0001', message: 'CONFLICT' }
    const { write, hooks } = setup(vi.fn().mockRejectedValue(error))
    await write.start(command()); await write.retry()
    expect(hooks.onRejected).toHaveBeenCalledWith(expect.objectContaining({ request: 'stable-request' }), error)
    expect(hooks.onUncertain).not.toHaveBeenCalled()
    expect(hooks.execute).toHaveBeenCalledOnce(); expect(write.locked.value).toBe(false)
  })
  it('并发点击不会重复发送，确认前保持 busy 和锁', async () => {
    const d = deferred<string>(); const { write, hooks } = setup(vi.fn().mockReturnValue(d.promise))
    const task = write.start(command())
    await write.start(command()); await write.retry()
    expect(hooks.execute).toHaveBeenCalledOnce(); expect(write.busy.value).toBe(true)
    d.resolve('saved'); await task
    expect(write.locked.value).toBe(false)
  })
  it('组件销毁后的成功或失败不执行 UI 回调', async () => {
    for (const fail of [false, true]) {
      const d = deferred<string>(); const { write, hooks, scope } = setup(vi.fn().mockReturnValue(d.promise))
      const task = write.start(command()); scope.stop()
      if (fail) d.reject(new Error('late failure')); else d.resolve('late success')
      await task
      expect(hooks.onSuccess).not.toHaveBeenCalled(); expect(hooks.onUncertain).not.toHaveBeenCalled()
      expect(hooks.onRejected).not.toHaveBeenCalled(); expect(write.locked.value).toBe(false)
    }
  })
  it('上下文 reset 后旧响应不能清除新请求或修改新状态', async () => {
    const old = deferred<string>(); const next = deferred<string>()
    const { write, hooks } = setup(vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise))
    const first = write.start(command()); write.reset()
    const second = write.start({ ...command(), request: 'new-context' })
    old.resolve('old'); await first
    expect(write.busy.value).toBe(true); expect(write.pending.value?.request).toBe('new-context')
    expect(hooks.onSuccess).not.toHaveBeenCalled()
    next.resolve('new'); await second
    expect(hooks.onSuccess).toHaveBeenCalledWith(expect.objectContaining({ request: 'new-context' }), 'new')
  })
  it('写入成功后的 UI/刷新异常不重新排队，不误调用失败回弹', async () => {
    const { write, hooks } = setup()
    hooks.onSuccess.mockRejectedValueOnce(new Error('refresh failed'))
    await write.start(command()); await write.retry()
    expect(hooks.execute).toHaveBeenCalledOnce(); expect(hooks.onEffectError).toHaveBeenCalledOnce()
    expect(hooks.onRejected).not.toHaveBeenCalled(); expect(hooks.onUncertain).not.toHaveBeenCalled()
    expect(write.pending.value).toBeNull(); expect(write.locked.value).toBe(false)
  })
})

describe('写入错误分类', () => {
  it('网络、未知错误、数据库资源/连接异常保留原请求，返回契约漂移也不能假装保存失败', () => {
    for (const error of [new TypeError('fetch failed'), {}, null, { code: '53300' }, { code: '08006' }, new ContractError('space_submit')]) expect(isUncertain(error)).toBe(true)
  })
  it('业务拒绝和 Data API 明确错误结束原请求', () => {
    for (const code of ['P0001', '42501', '23505', 'PGRST202']) expect(isUncertain({ code })).toBe(false)
  })
})
