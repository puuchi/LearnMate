// 真实本地 Supabase 产品验收；仅操作本次随机空间与明确登记的匿名用户。
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
const url = process.env.SUPABASE_URL
const anon = process.env.SUPABASE_ANON_KEY
const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
const options = { auth: { persistSession: false, autoRefreshToken: false } }
const spaces = []
const users = []
const clients = []
let admin
async function call(client, name, args) {
  const { data, error } = await client.rpc(name, args)
  if (error) throw Object.assign(new Error(error.message), { code: error.code })
  return data
}
async function denied(client, name, args, pattern = /FORBIDDEN|permission/i) {
  const { error } = await client.rpc(name, args)
  assert.ok(error, `${name} should be rejected`); assert.match(error.message, pattern)
}
async function connect() {
  const client = createClient(url, anon, options)
  const { data, error } = await client.auth.signInAnonymously()
  if (error) throw error
  users.push(data.user.id); clients.push(client); return client
}
async function createSpace(names = ['甲', '乙', '丙']) {
  const id = randomUUID(), key = randomBytes(32).toString('base64url')
  const result = await call(admin, 'admin_create_space', { p_id: id, p_key: key, p_title: '产品接口验收', p_names: names })
  spaces.push(id)
  return { id, key, members: Object.fromEntries(result.members.map(member => [member.nickname, member.id])) }
}
const dayPlus = (day, n) => { const date = new Date(`${day}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + n); return date.toISOString().slice(0, 10) }
try {
  if (!url || !anon || !secret || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) throw new Error('仅允许本地 Supabase，并需要公开与维护环境配置。')
  admin = createClient(url, secret, options)
  const s = await createSpace()
  const A = s.members['甲'], B = s.members['乙'], C = s.members['丙']
  const a = await connect(), b = await connect(), stranger = await connect()
  const opened = await call(a, 'space_open', { p_key: s.key }); await call(b, 'space_open', { p_key: s.key })
  assert.equal(opened.members.length, 3)
  assert.equal((await call(a, 'space_context', { p_space: s.id })).members.length, 3)
  await denied(stranger, 'space_today', { p_space: s.id, p_role: C })
  await denied(stranger, 'space_tags', { p_space: s.id })
  const save = async (uploader, title, answer = '', tags = []) => call(a, 'space_save_question', { p_space: s.id, p_uploader: uploader, p_id: randomUUID(), p_title: title, p_answer: answer, p_source: null, p_expected_version: null, p_request_id: randomUUID(), p_tags: tags })
  const own = await save(A, '甲的空答案题', '', ['操作系统'])
  const partner = await save(B, '乙的题', '乙的答案')
  const third = await save(C, '丙的空答案题')
  let today = await call(a, 'space_today', { p_space: s.id, p_role: A })
  const day = today.business_date
  assert.equal(today.items.length, 1); assert.equal(today.items[0].can_start, true)
  assert.equal(today.items[0].pending, true); assert.equal(today.items[0].answer_markdown, '')
  assert.equal((await call(a, 'space_today', { p_space: s.id, p_role: C })).items[0].question_id, third.id)
  let trials = await call(a, 'space_today', { p_space: s.id, p_role: A, p_scope: 'trial', p_source: B })
  const trial = trials.items.find(item => item.question_id === partner.id)
  const tried = await call(a, 'space_submit', { p_space: s.id, p_role: A, p_question: partner.id, p_rating: 'unmastered', p_seen_date: day, p_expected_version: trial.version, p_question_version: trial.question_version, p_request_id: randomUUID(), p_trial: true })
  assert.equal(tried.due_date, null); assert.equal(tried.is_trial, true)
  assert.equal((await call(a, 'space_today', { p_space: s.id, p_role: A })).items.length, 1)
  await call(a, 'space_mark_learned', { p_space: s.id, p_role: A, p_question_ids: [partner.id], p_request_id: randomUUID() })
  today = await call(a, 'space_today', { p_space: s.id, p_role: A })
  const joined = today.items.find(item => item.question_id === partner.id)
  assert.equal(joined.pending, true); assert.equal(joined.completed_today, false); assert.equal(joined.stage, 1)
  assert.equal(joined.due_date, day); assert.equal(joined.is_trial, false)
  const joinedReceipt = await call(a, 'space_submit', { p_space: s.id, p_role: A, p_question: partner.id, p_rating: 'mastered', p_seen_date: day, p_expected_version: joined.version, p_question_version: joined.question_version, p_request_id: randomUUID(), p_again: true })
  assert.equal(joinedReceipt.due_date, dayPlus(day, 1))
  today = await call(a, 'space_today', { p_space: s.id, p_role: A })
  const waiting = today.items.find(item => item.question_id === partner.id)
  assert.equal(waiting.pending, false); assert.equal(waiting.can_start, true); assert.equal(waiting.reason, 'again')
  const edited = await call(b, 'space_save_question', { p_space: s.id, p_uploader: B, p_id: own.id, p_title: own.title, p_answer: '修正', p_source: null, p_expected_version: own.version, p_request_id: randomUUID(), p_tags: ['操作系统', 'OS', ' os '] })
  assert.deepEqual(edited.uploaded_by, [A]); assert.equal(edited.learning_states.some(state => state.role_id === B), false)
  assert.equal((await call(a, 'space_tags', { p_space: s.id })).length, 2)
  assert.equal((await call(a, 'space_today', { p_space: s.id, p_role: A, p_tag: 'OS' })).items.length, 1)

  // 明确的历史 fixture：用于验证生产时钟下第4档先错后对再撤销。
  const advanced = await save(A, '第4档链路', '答案')
  const { error: seedProgress } = await admin.from('learning_progress').update({ stage: 4, first_learned_on: dayPlus(day, -1), due_date: day, version: 2 }).eq('learner_id', A).eq('question_id', advanced.id)
  if (seedProgress) throw seedProgress
  const { error: seedReview } = await admin.from('review_records').insert({ space_id: s.id, request_id: randomUUID(), actor_id: A, learner_id: A, question_id: advanced.id, question_version: 1, mode: 'personal', rating: 'mastered', business_date: dayPlus(day, -1), seen_date: dayPlus(day, -1), expected_version: 1, before_snapshot: { stage: 3, reinforcement: false, due_date: dayPlus(day, -1), first_learned_on: dayPlus(day, -1), version: 1 }, after_due_date: day, after_version: 2, is_trial: false })
  if (seedReview) throw seedReview
  const failed = await call(a, 'space_submit', { p_space: s.id, p_role: A, p_question: advanced.id, p_rating: 'unmastered', p_seen_date: day, p_expected_version: 2, p_question_version: 1, p_request_id: randomUUID(), p_again: true })
  assert.equal(failed.due_date, dayPlus(day, 1))
  const successArgs = { p_space: s.id, p_role: A, p_question: advanced.id, p_rating: 'mastered', p_seen_date: day, p_expected_version: failed.version, p_question_version: 1, p_request_id: randomUUID() }
  const success = await call(b, 'space_submit', successArgs)
  assert.equal(success.due_date, dayPlus(day, 15)); assert.deepEqual(await call(b, 'space_submit', successArgs), success)
  await denied(b, 'space_submit', { ...successArgs, p_rating: 'unmastered' }, /REQUEST_MISMATCH/)
  const undo = await call(a, 'space_undo', { p_space: s.id, p_role: A, p_record_id: success.record_id, p_expected_version: success.version, p_request_id: randomUUID() })
  assert.equal(undo.due_date, dayPlus(day, 1))
  today = await call(a, 'space_today', { p_space: s.id, p_role: A })
  assert.equal(today.items.find(item => item.question_id === advanced.id).stage, 3)

  const batch = { p_space: s.id, p_uploader: C, p_batch_id: randomUUID(), p_items: [{ id: randomUUID(), title: '批次题', answer_markdown: '', source: 'Obsidian', action: 'create', expected_version: null, tags: ['操作系统'] }], p_learners: [] }
  const imported = await call(a, 'space_confirm_import', batch)
  assert.deepEqual(imported, { count: 1, learned_count: 1 }); assert.deepEqual(await call(b, 'space_confirm_import', batch), imported)
  await denied(b, 'space_confirm_import', { ...batch, p_learners: [A] }, /REQUEST_MISMATCH/)

  const starts = [A, B].map(p_role => ({ p_space: s.id, p_role, p_id: randomUUID(), p_title: '', p_start: `${day}T10:00:00+08:00`, p_end: null, p_member: C, p_expected_version: null, p_request_id: randomUUID() }))
  const outcomes = await Promise.allSettled([call(a, 'space_save_schedule', starts[0]), call(b, 'space_save_schedule', starts[1])])
  const winners = outcomes.filter(result => result.status === 'fulfilled')
  assert.equal(winners.length, 1); assert.equal(outcomes.filter(result => result.status === 'rejected').length, 1)
  assert.match(outcomes.find(result => result.status === 'rejected').reason.message, /ALREADY_RUNNING/)
  const running = winners[0].value
  const records = await call(a, 'space_schedules', { p_space: s.id, p_start: `${day}T00:00:00+08:00`, p_end: `${dayPlus(day, 1)}T00:00:00+08:00` })
  assert.equal(records.length, 1); assert.equal(records[0].id, running.id); assert.equal(running.member_id, C)
  const ended = await call(b, 'space_save_schedule', { ...starts[0], p_role: B, p_id: running.id, p_end: new Date(Date.parse(running.starts_at) + 25 * 60_000).toISOString(), p_expected_version: running.version, p_request_id: randomUUID() })
  assert.equal(ended.id, running.id); assert.equal(Date.parse(ended.ends_at) - Date.parse(ended.starts_at), 25 * 60_000)
  const original = starts[outcomes.findIndex(result => result.status === 'fulfilled')]
  assert.deepEqual(await call(a, 'space_save_schedule', original), running)
  assert.equal((await call(a, 'space_schedules', { p_space: s.id, p_start: `${day}T00:00:00+08:00`, p_end: `${dayPlus(day, 1)}T00:00:00+08:00` }))[0].ends_at, ended.ends_at)
  const other = await createSpace(['别处'])
  await call(stranger, 'space_open', { p_key: other.key })
  await denied(stranger, 'space_library', { p_space: s.id })
  await denied(a, 'space_save_schedule', { ...starts[0], p_id: randomUUID(), p_member: other.members['别处'], p_request_id: randomUUID() })
  console.log('真实本地产品接口通过：三成员、空答案、标签、试答后同日加入、最后评价/撤销、批次幂等、两设备同成员并发开始与跨空间隔离。')
} catch (error) { console.error(error.stack || error.message); process.exitCode = 1 }
finally {
  if (admin) for (const spaceId of spaces) {
    for (const table of ['question_tags', 'trial_states', 'review_records', 'learning_progress', 'question_uploads', 'schedules', 'tags', 'questions', 'members', 'space_sessions', 'import_batches']) {
      const { error } = await admin.from(table).delete().eq('space_id', spaceId)
      if (error) { console.error(`清理本次 ${table} 失败：${error.message}`); process.exitCode = 1 }
    }
    const { error } = await admin.from('spaces').delete().eq('id', spaceId)
    if (error) { console.error(`清理测试空间失败：${error.message}`); process.exitCode = 1 }
  }
  if (admin) for (const id of users) { const { error } = await admin.auth.admin.deleteUser(id); if (error) { console.error(`清理测试匿名用户失败：${error.message}`); process.exitCode = 1 } }
  for (const client of clients) await client.auth.signOut({ scope: 'local' }).catch(() => {})
  console.log('只清理本次创建的测试空间和已登记匿名用户。')
}
