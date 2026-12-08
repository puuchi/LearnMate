// 客户端 RPC 的唯一可执行数据契约。SQL 仍是权限、日期和排期的权威。
// schema 同时推导类型并解码未知 JSON，调用者不能自行指定返回类型。
export interface Schema<T> { parse(value: unknown, path: string): T }
export type Infer<S> = S extends Schema<infer T> ? T : never
type Shape = Record<string, Schema<unknown>>
type ObjectValue<S extends Shape> = {
  [K in keyof S as undefined extends Infer<S[K]> ? never : K]: Infer<S[K]>
} & { [K in keyof S as undefined extends Infer<S[K]> ? K : never]?: Infer<S[K]> }

export class ContractError extends Error {
  constructor(path: string) { super(`RPC_CONTRACT: 接口数据不符合契约（${path}），请检查客户端与数据库版本。`); this.name = 'ContractError' }
}
function scalar<T>(check: (value: unknown) => value is T): Schema<T> {
  return { parse(value, path) { if (!check(value)) throw new ContractError(path); return value } }
}
const text = scalar((v): v is string => typeof v === 'string')
const integer = scalar((v): v is number => typeof v === 'number' && Number.isSafeInteger(v))
const boolean = scalar((v): v is boolean => typeof v === 'boolean')
function nullable<T>(schema: Schema<T>): Schema<T | null> {
  return { parse: (v, p) => v === null ? null : schema.parse(v, p) }
}
function optional<T>(schema: Schema<T>): Schema<T | undefined> {
  return { parse: (v, p) => v === undefined ? undefined : schema.parse(v, p) }
}
function defaulted<T>(schema: Schema<T>, fallback: T): Schema<T> {
  return { parse: (v, p) => schema.parse(v === undefined ? fallback : v, p) }
}
function array<T>(schema: Schema<T>): Schema<T[]> {
  return { parse(v, p) { if (!Array.isArray(v)) throw new ContractError(p); return v.map((item, i) => schema.parse(item, `${p}[${i}]`)) } }
}
function object<S extends Shape>(shape: S): Schema<ObjectValue<S>> {
  return { parse(v, p) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ContractError(p)
    const input = v as Record<string, unknown>
    const output: Record<string, unknown> = {}
    for (const key of Object.keys(shape)) output[key] = shape[key]!.parse(input[key], `${p}.${key}`)
    return output as ObjectValue<S>
  } }
}
function oneOf<const T extends readonly string[]>(values: T): Schema<T[number]> {
  return scalar((v): v is T[number] => typeof v === 'string' && values.includes(v))
}
const member = object({ id: text, space_id: text, nickname: text, color: text })
const space = object({ id: text, title: text, members: array(member) })
const learningState = object({ role_id: text, stage: integer, reinforcement: boolean, due_date: text, version: integer })
const question = object({ id: text, space_id: text, title: text, answer_markdown: text,
  source: nullable(text), version: integer, uploaded_by: array(text),
  tags: defaulted(array(text), []), tag_details: optional(array(object({ name: text, origin: oneOf(['manual','auto']), reason: text, score: integer }))), learning_states: defaulted(array(learningState), []) })
const todayItem = object({ question_id: text, title: text, answer_markdown: text, source: nullable(text),
  question_version: integer, version: integer, first_learned_on: nullable(text), due_date: nullable(text),
  stage: integer, reinforcement: boolean, practice_again_on: nullable(text), learned: boolean,
  pending: boolean, can_start: boolean, completed_today: boolean, is_trial: defaulted(boolean, false), tags: defaulted(array(text), []),
  reason: oneOf(['new', 'due', 'overdue', 'again', 'unlearned', 'completed']),
  uploaded_by: array(text), latest_record_id: nullable(text) })
const today = object({ business_date: text, role_id: text, source_id: nullable(text), items: array(todayItem),
  last_review: nullable(object({ record_id: text, question_id: text, version: integer })) })
const schedule = object({ id: text, title: text, starts_at: text, ends_at: nullable(text),
  member_id: text, created_by: text, version: integer, legacy_schedule_id: defaulted(nullable(text), null) })
const rating = oneOf(['mastered', 'unmastered'])
const reviewReceipt = object({ record_id: text, due_date: nullable(text), version: integer, is_trial: defaulted(boolean, false) })
const importItem = object({ id: text, title: text, answer_markdown: text, source: nullable(text),
  action: oneOf(['create', 'reuse', 'update']), expected_version: nullable(integer), allow_duplicate: optional(boolean), tags: optional(array(text)) })
const roleArgs = { p_space: text, p_role: text }
const writeArgs = { ...roleArgs, p_request_id: text }
const versionArgs = { ...writeArgs, p_expected_version: integer }

export const rpcContracts = {
  space_create_note_connection: { args: object({ p_space: text, p_member: text, p_kind: oneOf(['obsidian', 'yuque']), p_label: text, p_token: text, p_request_id: text }), result: object({ id: text }) },
  space_note_connections: { args: object({ p_space: text }), result: array(object({ id: text, member_id: text, kind: oneOf(['obsidian', 'yuque']), label: text, revoked: boolean })) },
  space_revoke_note_connection: { args: object({ p_space: text, p_connection: text }), result: object({ revoked: boolean }) },
  space_note_conflicts: { args: object({ p_space: text }), result: array(object({ id: text, question_id: text, question_version: integer, title: text, answer: text, incoming_title: text, incoming_answer: text, source_url: text, duplicate: boolean, member_id: text, kind: oneOf(['obsidian', 'yuque']) })) },
  space_resolve_note_conflict: { args: object({ p_space: text, p_conflict: text, p_choice: oneOf(['source', 'system', 'separate']), p_expected_version: integer, p_request_id: text }), result: object({ resolved: boolean }) },
  space_open: { args: object({ p_key: text }), result: space },
  space_context: { args: object({ p_space: text }), result: space },
  space_today: { args: object({ ...roleArgs, p_source: optional(nullable(text)), p_tag: optional(nullable(text)), p_scope: optional(oneOf(['learning', 'trial'])) }), result: today },
  space_submit: { args: object({ ...versionArgs, p_question: text, p_rating: rating, p_seen_date: text, p_question_version: integer, p_trial: optional(boolean), p_again: optional(boolean) }), result: reviewReceipt },
  space_again: { args: object({ ...versionArgs, p_question: text, p_waiting: boolean, p_seen_date: text, p_trial: optional(boolean) }), result: object({ version: integer }) },
  space_undo: { args: object({ ...versionArgs, p_record_id: text }), result: object({ due_date: nullable(text), version: integer }) },
  space_question_order: { args: object({ ...roleArgs, p_kind: oneOf(['library', 'review']) }), result: object({ ids: array(text), version: integer }) },
  space_save_question_order: { args: object({ ...roleArgs, p_kind: oneOf(['library', 'review']), p_ids: array(text), p_version: integer }), result: object({ ids: array(text), version: integer }) },
  space_library: { args: object({ p_space: text, p_source: nullable(text) }), result: array(question) },
  space_tags: { args: object({ p_space: text }), result: array(text) },
  space_save_question: { args: object({ p_space: text, p_uploader: text, p_id: text, p_title: text,
    p_answer: text, p_source: nullable(text), p_expected_version: nullable(integer), p_request_id: text, p_tags: optional(array(text)) }), result: question },
  space_mark_learned: { args: object({ ...writeArgs, p_question_ids: array(text) }), result: object({ count: integer }) },
  space_confirm_import: { args: object({ p_space: text, p_uploader: text, p_batch_id: text,
    p_items: array(importItem), p_learners: array(text) }), result: object({ count: integer, learned_count: integer }) },
  space_schedules: { args: object({ p_space: text, p_start: text, p_end: text }), result: array(schedule) },
  space_save_schedule: { args: object({ ...writeArgs, p_id: text, p_title: text, p_start: text, p_end: nullable(text),
    p_member: text, p_expected_version: nullable(integer) }), result: schedule },
  space_restore_deleted_schedule: { args: object({ ...writeArgs, p_delete_request_id: text }), result: schedule },
  space_delete_schedule: { args: object({ ...versionArgs, p_id: text }), result: object({ deleted: scalar((v): v is true => v === true) }) },
} as const

export type RpcName = keyof typeof rpcContracts
export type RpcArgs<K extends RpcName> = Infer<(typeof rpcContracts)[K]['args']>
export type RpcResult<K extends RpcName> = Infer<(typeof rpcContracts)[K]['result']>
export type Member = Infer<typeof member>
export type Space = Infer<typeof space>
export type Question = Infer<typeof question>
export type LearningState = Infer<typeof learningState>
export type TodayItem = Infer<typeof todayItem>
export type Today = Infer<typeof today>
export type Schedule = Infer<typeof schedule>
export type Rating = Infer<typeof rating>
export type ReviewInput = RpcArgs<'space_submit'>
export type ReviewReceipt = Infer<typeof reviewReceipt>
export type ImportItem = Infer<typeof importItem>

export function decodeRpcResult<K extends RpcName>(name: K, value: unknown): RpcResult<K> {
  // TypeScript 在索引泛型时丢失键与 schema 的关联；唯一断言收口在已校验边界。
  return rpcContracts[name].result.parse(value, name) as RpcResult<K>
}
