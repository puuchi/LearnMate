import { ref } from 'vue'
import { rpc, errorMessage } from './supabase'

export function orderItems<T>(items: T[], ids: string[], id: (item: T) => string): T[] {
  const rank = new Map(ids.map((value, index) => [value, index]))
  return [...items].sort((a, b) => (rank.get(id(a)) ?? Infinity) - (rank.get(id(b)) ?? Infinity))
}
export function moveVisible(all: string[], visible: string[], source: string, target: string, after: boolean): string[] {
  if (source === target || !visible.includes(source) || !visible.includes(target)) return all
  const reordered = visible.filter(id => id !== source)
  reordered.splice(reordered.indexOf(target) + Number(after), 0, source)
  const allowed = new Set(visible); let i = 0
  return all.map(id => allowed.has(id) ? reordered[i++]! : id)
}
export function useQuestionOrder(space: string, role: string, kind: 'library' | 'review', onError: (message: string) => void) {
  const ids = ref<string[]>([]), version = ref(0), saving = ref(false), ready = ref(false)
  async function load() {
    try { const result = await rpc('space_question_order', { p_space: space, p_role: role, p_kind: kind }); if (!Array.isArray(result?.ids) || typeof result.version !== 'number') throw new Error('排序数据读取失败') ; ids.value = result.ids; version.value = result.version; ready.value = true }
    catch (e) { ready.value = false; onError(errorMessage(e)) }
  }
  async function move(all: string[], visible: string[], source: string, target: string, after: boolean) {
    if (!ready.value || saving.value) return
    const combined = [...ids.value.filter(id => !all.includes(id)), ...all]
    const next = moveVisible(combined, visible, source, target, after)
    if (next === combined) return
    saving.value = true
    try { const result = await rpc('space_save_question_order', { p_space: space, p_role: role, p_kind: kind, p_ids: next, p_version: version.value }); ids.value = result.ids; version.value = result.version }
    catch (e) { onError(errorMessage(e)); await load() }
    finally { saving.value = false }
  }
  return { ids, saving, ready, load, move }
}
