import type { TodayItem } from '../../lib/types'
import { orderItems } from '../../lib/questionOrder'

export function orderedItems(items: TodayItem[]): TodayItem[] {
  return [...items].sort((a, b) => {
    const rank = (item: TodayItem) => item.reason === 'again' ? 0 : item.reinforcement ? 1 : item.reason === 'overdue' ? 2 : item.reason === 'due' ? 3 : item.reason === 'new' ? 4 : 5
    return rank(a) - rank(b) || (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.question_id.localeCompare(b.question_id)
  })
}
export function makeQueue(items: TodayItem[], random = false, first?: string, selected?: string[], rng = Math.random, order: string[] = []): string[] {
  const chosen = selected ? new Set(selected) : null
  const ids = orderItems(orderedItems(items), order, item => item.question_id).filter(i => i.can_start && (chosen ? chosen.has(i.question_id) : (i.pending && i.reason !== 'again') || i.question_id === first)).map(i => i.question_id)
  if (random) {
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[ids[i], ids[j]] = [ids[j]!, ids[i]!]
    }
  }
  return first && ids.includes(first) ? [first, ...ids.filter(id => id !== first)] : ids
}
export function reconcileQueue(queue: string[], items: TodayItem[]): string[] {
  const eligible = new Set(items.filter(i => i.can_start).map(i => i.question_id))
  return queue.filter(id => eligible.has(id))
}
export function shanghaiDate(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
