// 本地真实 Supabase 接口验收：独立测试空间 + 匿名会话 + 两角色独立数据。
// 只在本地 Supabase 运行；结束时只清理本次创建的空间和匿名用户。
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const url = process.env.SUPABASE_URL
const publicKey = process.env.SUPABASE_ANON_KEY
const adminKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const options = { auth: { persistSession: false, autoRefreshToken: false } }

const spaceId = randomUUID()
const spaceKey = randomBytes(32).toString('base64url')
const clients = []
const userIds = []
const createdSpaces = []
let admin
let roleA
let roleB

async function call(client, name, args) {
  const { data, error } = await client.rpc(name, args)
  if (error) throw error
  return data
}

async function expectFailure(client, name, args, pattern) {
  const { error } = await client.rpc(name, args)
  assert.ok(error, `${name} 应该被拒绝`)
  assert.match(`${error.message} ${error.details ?? ''} ${error.hint ?? ''}`, pattern, `${name} 错误原因`)
}

async function connect() {
  const client = createClient(url, publicKey, options)
  const { data, error } = await client.auth.signInAnonymously()
  if (error) throw error
  if (data.user?.id) userIds.push(data.user.id)
  clients.push(client)
  return client
}

async function submit(client, role, item, rating, extra = {}) {
  return call(client, 'space_submit', {
    p_space: spaceId,
    p_role: role,
    p_question: item.question_id,
    p_rating: rating,
    p_seen_date: extra.seenDate,
    p_expected_version: item.version,
    p_question_version: item.question_version,
    p_request_id: randomUUID(),
  })
}

function findItem(today, id) {
  const item = today.items.find(row => row.question_id === id)
  assert.ok(item, '题单里应该有这道题')
  return item
}

try {
  if (!url || !adminKey || !publicKey) throw new Error('需要 SUPABASE_URL、公开 key 和维护 key；不会在日志输出。')
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) throw new Error('本检查仅允许本地 Supabase。')
  admin = createClient(url, adminKey, options)
  const { data: created, error: createError } = await admin.rpc('admin_create_space', {
    p_id: spaceId,
    p_key: spaceKey,
    p_title: '本地接口验收',
    p_names: ['小玲', '小陈'],
  })
  if (createError) throw createError
  createdSpaces.push(spaceId)
  roleA = created.members.find(member => member.nickname === '小玲')?.id
  roleB = created.members.find(member => member.nickname === '小陈')?.id
  assert.ok(roleA && roleB, '空间应有两个角色')

  const a = await connect()
  const b = await connect()
  const c = await connect()
  const openedA = await call(a, 'space_open', { p_key: spaceKey })
  const openedB = await call(b, 'space_open', { p_key: spaceKey })
  assert.equal(openedA.id, spaceId)
  assert.deepEqual(openedB.members.map(member => member.id).sort(), [roleA, roleB].sort())
  assert.deepEqual(await call(a, 'space_context', { p_space: spaceId }), openedA)

  // 未授权会话看不到这个空间。
  await expectFailure(c, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleA }, /FORBIDDEN|42501|permission/i)
  await expectFailure(c, 'space_library', { p_space: spaceId, p_source: null }, /FORBIDDEN|42501|permission/i)
  await expectFailure(c, 'space_schedules', { p_space: spaceId, p_start: new Date().toISOString(), p_end: new Date(Date.now() + 86400000).toISOString() }, /FORBIDDEN|42501|permission/i)

  // 两角色各自上传：题目带上传关系，内容互相可见，归属各算各的。
  const ownA = []
  for (const index of [1, 2, 3, 4]) {
    const id = randomUUID()
    const saved = await call(a, 'space_save_question', {
      p_space: spaceId, p_uploader: roleA, p_id: id,
      p_title: `小玲的验收题 ${index}`, p_answer: `小玲第 ${index} 题的答案。`, p_source: '本地验收',
      p_expected_version: null, p_request_id: randomUUID(),
    })
    assert.deepEqual(saved.uploaded_by, [roleA])
    ownA.push(saved)
  }
  const ownB = []
  for (const index of [1, 2]) {
    const id = randomUUID()
    const saved = await call(b, 'space_save_question', {
      p_space: spaceId, p_uploader: roleB, p_id: id,
      p_title: `小陈的验收题 ${index}`, p_answer: `小陈第 ${index} 题的答案。`, p_source: null,
      p_expected_version: null, p_request_id: randomUUID(),
    })
    assert.deepEqual(saved.uploaded_by, [roleB])
    ownB.push(saved)
  }
  const libraryA = await call(a, 'space_library', { p_space: spaceId, p_source: roleA })
  const libraryB = await call(b, 'space_library', { p_space: spaceId, p_source: roleB })
  assert.deepEqual(libraryA.map(row => row.id).sort(), ownA.map(row => row.id).sort())
  assert.deepEqual(libraryB.map(row => row.id).sort(), ownB.map(row => row.id).sort())
  assert.equal((await call(a, 'space_library', { p_space: spaceId, p_source: null })).length, 6)

  // 同名题不静默覆盖。
  await expectFailure(a, 'space_save_question', {
    p_space: spaceId, p_uploader: roleA, p_id: randomUUID(), p_title: '小玲的验收题 1', p_answer: '重复',
    p_source: null, p_expected_version: null, p_request_id: randomUUID(),
  }, /DUPLICATE/)

  // 只有显式学过才建立进度；只入库未学不算今日待做，但可以主动开始。
  await call(a, 'space_mark_learned', { p_space: spaceId, p_role: roleA, p_question_ids: ownA.map(row => row.id), p_request_id: randomUUID() })
  let todayA = await call(a, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleA })
  assert.equal(todayA.items.filter(row => row.pending).length, 4)
  assert.equal(todayA.items.filter(row => row.learned).length, 4)
  const partnerSourceA = await call(a, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleB })
  assert.equal(partnerSourceA.items.length, 2)
  assert.ok(partnerSourceA.items.every(row => !row.learned && !row.pending && row.can_start), '未练过的搭档题可以开始')
  let todayB = await call(b, 'space_today', { p_space: spaceId, p_role: roleB, p_source: roleB })
  assert.equal(todayB.items.filter(row => row.learned).length, 0)
  assert.equal(todayB.items.filter(row => row.pending).length, 0)

  // 小玲答题不改变小陈的进度和待做。
  const first = findItem(todayA, ownA[0].id)
  const receiptA = await submit(a, roleA, first, 'mastered', { seenDate: todayA.business_date })
  assert.ok(receiptA.record_id)
  todayA = await call(a, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleA })
  assert.equal(todayA.items.filter(row => row.pending).length, 3)
  assert.equal(findItem(todayA, ownA[0].id).completed_today, true)
  assert.equal(todayA.last_review.record_id, receiptA.record_id)
  todayB = await call(b, 'space_today', { p_space: spaceId, p_role: roleB, p_source: roleA })
  assert.equal(findItem(todayB, ownA[0].id).learned, false)
  assert.equal(findItem(todayB, ownA[0].id).pending, false)

  // 同请求重试返回原回执，不重复记账。
  const q2 = findItem(todayA, ownA[1].id)
  const retryId = randomUUID()
  const retryArgs = {
    p_space: spaceId, p_role: roleA, p_question: q2.question_id, p_rating: 'unmastered',
    p_seen_date: todayA.business_date, p_expected_version: q2.version,
    p_question_version: q2.question_version, p_request_id: retryId,
  }
  const retryFirst = await call(a, 'space_submit', retryArgs)
  const retrySecond = await call(a, 'space_submit', retryArgs)
  assert.deepEqual(retrySecond, retryFirst)
  await expectFailure(a, 'space_submit', { ...retryArgs, p_rating: 'mastered' }, /REQUEST|IDEMPOT|请求/i)

  // 稍后再练当天有效，再答题仍按同日规则；撤销恢复最近一次评价。
  todayA = await call(a, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleA })
  let again = findItem(todayA, ownA[0].id)
  await call(a, 'space_again', {
    p_space: spaceId, p_role: roleA, p_question: again.question_id, p_waiting: true,
    p_seen_date: todayA.business_date, p_expected_version: again.version, p_request_id: randomUUID(),
  })
  todayA = await call(a, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleA })
  again = findItem(todayA, ownA[0].id)
  assert.equal(again.pending, true)
  assert.equal(again.reason, 'again')
  const againReceipt = await submit(a, roleA, again, 'unmastered', { seenDate: todayA.business_date })
  todayA = await call(a, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleA })
  const undone = findItem(todayA, ownA[0].id)
  assert.equal(undone.completed_today, true)
  await call(a, 'space_undo', {
    p_space: spaceId, p_role: roleA, p_record_id: againReceipt.record_id,
    p_expected_version: againReceipt.version, p_request_id: randomUUID(),
  })
  todayA = await call(a, 'space_today', { p_space: spaceId, p_role: roleA, p_source: roleA })
  const afterUndo = findItem(todayA, ownA[0].id)
  // 撤销只回退最近这次再练评价：当天先前那条掌握评价仍有效，稍后再练标记恢复。
  assert.equal(afterUndo.completed_today, true)
  assert.equal(afterUndo.pending, true)
  assert.equal(afterUndo.reason, 'again')
  assert.ok(afterUndo.version > undone.version, '撤销后进度版本递增')

  // 语雀导入：同批次同内容幂等，复用已有题不重复建题。
  const batchId = randomUUID()
  const items = [
    { id: randomUUID(), title: '导入题 A', answer_markdown: '导入答案 A', source: '语雀', action: 'create' },
    { id: randomUUID(), title: '导入题 B', answer_markdown: '导入答案 B', source: '语雀', action: 'create' },
  ]
  const importArgs = { p_space: spaceId, p_uploader: roleB, p_batch_id: batchId, p_items: items, p_learners: [roleB] }
  const importedFirst = await call(b, 'space_confirm_import', importArgs)
  const importedSecond = await call(b, 'space_confirm_import', importArgs)
  assert.deepEqual(importedSecond, importedFirst)
  assert.deepEqual(importedFirst, { count: 2, learned_count: 2 })
  const importedLibrary = await call(b, 'space_library', { p_space: spaceId, p_source: roleB })
  assert.equal(importedLibrary.length, 4)
  const importedA = importedLibrary.find(row => row.id === items[0].id)
  assert.deepEqual(importedA.uploaded_by, [roleB])
  const reuse = await call(b, 'space_confirm_import', {
    p_space: spaceId, p_uploader: roleB, p_batch_id: randomUUID(),
    p_items: [{ id: items[0].id, title: '导入题 A', answer_markdown: '不应覆盖', source: '语雀', action: 'reuse', expected_version: importedA.version }],
    p_learners: [],
  })
  assert.deepEqual(reuse, { count: 1, learned_count: 0 })
  assert.equal((await call(b, 'space_library', { p_space: spaceId, p_source: roleB })).find(row => row.id === items[0].id).answer_markdown, '导入答案 A')
  await expectFailure(b, 'space_confirm_import', {
    p_space: spaceId, p_uploader: roleB, p_batch_id: randomUUID(),
    p_items: [{ id: items[0].id, title: '导入题 A', answer_markdown: '覆盖', source: null, action: 'update', expected_version: 0 }],
    p_learners: [],
  }, /CONFLICT/)

  // 共同日程：一个角色创建，另一个角色能看到并改期，版本递增。
  const start = new Date(Date.now() + 3600000)
  const end = new Date(start.getTime() + 3600000)
  const scheduleId = randomUUID()
  const savedSchedule = await call(a, 'space_save_schedule', {
    p_space: spaceId, p_role: roleA, p_id: scheduleId, p_title: '共同复习',
    p_start: start.toISOString(), p_end: end.toISOString(), p_participants: [roleA, roleB],
    p_expected_version: null, p_request_id: randomUUID(),
  })
  assert.deepEqual(savedSchedule.participant_ids.slice().sort(), [roleA, roleB].sort())
  const windowStart = new Date(start.getTime() - 86400000).toISOString()
  const windowEnd = new Date(end.getTime() + 86400000).toISOString()
  const seenByB = await call(b, 'space_schedules', { p_space: spaceId, p_start: windowStart, p_end: windowEnd })
  assert.equal(seenByB.length, 1)
  const movedStart = new Date(start.getTime() + 7200000)
  const movedEnd = new Date(end.getTime() + 7200000)
  const moved = await call(b, 'space_save_schedule', {
    p_space: spaceId, p_role: roleB, p_id: scheduleId, p_title: '共同复习（改期）',
    p_start: movedStart.toISOString(), p_end: movedEnd.toISOString(), p_participants: [roleA, roleB],
    p_expected_version: seenByB[0].version, p_request_id: randomUUID(),
  })
  assert.equal(moved.version, seenByB[0].version + 1)
  const seenByA = await call(a, 'space_schedules', { p_space: spaceId, p_start: windowStart, p_end: windowEnd })
  assert.equal(seenByA[0].title, '共同复习（改期）')
  assert.equal(new Date(seenByA[0].starts_at).getTime(), movedStart.getTime())
  await expectFailure(c, 'space_schedules', { p_space: spaceId, p_start: windowStart, p_end: windowEnd }, /FORBIDDEN|42501|permission/i)
  await call(a, 'space_delete_schedule', {
    p_space: spaceId, p_role: roleA, p_id: scheduleId,
    p_expected_version: moved.version, p_request_id: randomUUID(),
  })
  assert.equal((await call(a, 'space_schedules', { p_space: spaceId, p_start: windowStart, p_end: windowEnd })).length, 0)

  // 跨空间隔离：另一个空间的私密链接打不开这个空间。
  const otherSpaceId = randomUUID()
  const otherKey = randomBytes(32).toString('base64url')
  const { error: otherError } = await admin.rpc('admin_create_space', {
    p_id: otherSpaceId, p_key: otherKey, p_title: '隔离检查', p_names: ['小玲', '小陈'],
  })
  if (otherError) throw otherError
  createdSpaces.push(otherSpaceId)
  await call(c, 'space_open', { p_key: otherKey })
  await expectFailure(c, 'space_library', { p_space: spaceId, p_source: null }, /FORBIDDEN|42501|permission/i)
  const otherLibrary = await call(c, 'space_library', { p_space: otherSpaceId, p_source: null })
  assert.deepEqual(otherLibrary, [])

  console.log('本地真实匿名会话 + Data API 通过：空间授权、上传归属、独立进度、再练/撤销、导入幂等、共同日程、跨空间隔离。')
} catch (error) {
  console.error(error.stack || error.message)
  process.exitCode = 1
} finally {
  if (admin) {
    const cleanup = [
      ['import_batches', 'space_id'],
      ['schedules', 'space_id'],
      ['review_records', 'space_id'],
      ['learning_progress', 'space_id'],
      ['question_uploads', 'space_id'],
      ['questions', 'space_id'],
      ['members', 'space_id'],
      ['space_sessions', 'space_id'],
    ]
    for (const id of createdSpaces) {
      for (const [table, column] of cleanup) {
        const { error } = await admin.from(table).delete().eq(column, id)
        if (error) { console.error(`清理本次 ${table} 失败：`, error.message); process.exitCode = 1 }
      }
      const { error: spaceError } = await admin.from('spaces').delete().eq('id', id)
      if (spaceError) { console.error('清理本次测试空间失败：', spaceError.message); process.exitCode = 1 }
    }
    if (!process.exitCode) console.log('仅清理了本次创建的测试空间、题目和日程。')
  }
  for (const id of userIds) {
    const { error } = await admin.auth.admin.deleteUser(id)
    if (error) { console.error('清理本次匿名会话失败：', error.message); process.exitCode = 1 }
  }
  for (const client of clients) await client.auth.signOut({ scope: 'local' }).catch(() => {})
}