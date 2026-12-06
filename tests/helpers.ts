import type { Member, Space, TodayItem } from '../src/lib/types'
export const memberA: Member = { id: 'role-a', space_id: 'space-a', nickname: '小玲', color: '#28594b' }
export const memberB: Member = { id: 'role-b', space_id: 'space-a', nickname: '小陈', color: '#9a7652' }
export const memberC: Member = { id: 'role-c', space_id: 'space-a', nickname: '第三位', color: '#446b9b' }
export const space: Space = { id: 'space-a', title: '双人学习', members: [memberA, memberB] }
export const item = (id = 'q1', patch: Partial<TodayItem> = {}): TodayItem => ({
  question_id: id, title: id, answer_markdown: '答案', source: null, question_version: 1, version: 1,
  first_learned_on: '2026-12-04', due_date: '2026-12-04', stage: 1, reinforcement: false,
  practice_again_on: null, learned: true, pending: true, can_start: true, completed_today: false,
  reason: 'due', uploaded_by: [memberA.id], latest_record_id: null, is_trial: false, tags: [], ...patch,
})
