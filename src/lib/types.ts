export type Rating = 'mastered' | 'unmastered'
export interface Member { id: string; space_id: string; nickname: string; color: string }
export interface Space { id: string; title: string; members: Member[] }
export interface Question {
  id: string; space_id: string; title: string; answer_markdown: string
  source: string | null; version: number; uploaded_by: string[]
}
export interface TodayItem {
  question_id: string; title: string; answer_markdown: string; source: string | null
  question_version: number; version: number; first_learned_on: string | null
  due_date: string | null; stage: number; reinforcement: boolean
  practice_again_on: string | null; learned: boolean; pending: boolean; can_start: boolean
  completed_today: boolean; reason: 'new' | 'due' | 'overdue' | 'again' | 'unlearned' | 'completed'
  uploaded_by: string[]; latest_record_id: string | null
}
export interface Today {
  business_date: string; role_id: string; source_id: string; items: TodayItem[]
  last_review: { record_id: string; question_id: string; version: number } | null
}
export interface ReviewInput {
  p_space: string; p_role: string; p_question: string; p_rating: Rating
  p_seen_date: string; p_expected_version: number; p_question_version: number; p_request_id: string
}
export interface ReviewReceipt { record_id: string; due_date: string; version: number }
export interface Schedule {
  id: string; title: string; starts_at: string; ends_at: string
  participant_ids: string[]; created_by: string; version: number
}
