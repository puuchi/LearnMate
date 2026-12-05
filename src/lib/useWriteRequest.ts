import { computed, onScopeDispose, ref, shallowRef, toRaw } from 'vue'
import { isUncertain } from './supabase'

// 请求上下文只含普通 DTO 和可选的 UI 回调（如日历 revert）。
// 复制并冻结数据，函数保留身份；不复制全局 store 或外部服务对象。
function snapshot<T>(value: T): T {
  if (!value || typeof value !== 'object') return value
  const raw = toRaw(value)
  if (Array.isArray(raw)) return Object.freeze(raw.map(snapshot)) as T
  if (Object.getPrototypeOf(raw) !== Object.prototype) throw new Error('写入上下文必须是普通数据对象。')
  return Object.freeze(Object.fromEntries(Object.entries(raw).map(([key, item]) => [key, snapshot(item)]))) as T
}

interface WriteOptions<C, R> {
  execute(command: C): Promise<R>
  onAttempt?(): void
  onSuccess(command: C, result: R): void | Promise<void>
  onRejected(command: C, error: unknown): void | Promise<void>
  onUncertain(command: C, error: unknown): void
  onEffectError(error: unknown): void
}

/** 一次局部写入的生命周期；不持久化、不自动重试、不理解具体业务。 */
export function useWriteRequest<C, R>(options: WriteOptions<C, R>) {
  const pending = shallowRef<C | null>(null)
  const busy = ref(false)
  const locked = computed(() => busy.value || pending.value !== null)
  let generation = 0
  let disposed = false

  function reset() {
    generation++
    pending.value = null
    busy.value = false
  }
  onScopeDispose(() => { disposed = true; reset() })

  async function send(command: C) {
    const token = generation
    const current = () => !disposed && token === generation
    busy.value = true
    try {
      options.onAttempt?.()
      let result: R
      try {
        result = await options.execute(command)
      } catch (error) {
        if (!current()) return
        if (isUncertain(error)) options.onUncertain(command, error)
        else {
          pending.value = null
          await options.onRejected(command, error)
        }
        return
      }
      if (!current()) return
      // 先确认网络写入，再做 UI 效果。刷新失败绝不能把已成功写入重新变成待重试。
      pending.value = null
      await options.onSuccess(command, result)
    } catch (error) {
      if (current()) options.onEffectError(error)
    } finally {
      if (current()) busy.value = false
    }
  }
  async function start(command: C) {
    if (disposed || locked.value) return
    pending.value = snapshot(command)
    await send(pending.value)
  }
  async function retry() {
    if (disposed || busy.value || pending.value === null) return
    await send(pending.value)
  }
  return { pending, busy, locked, start, retry, reset }
}
