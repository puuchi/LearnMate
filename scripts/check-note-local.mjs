// Real local integration rehearsal. Only a random, explicitly tracked space/user/assets are mutated.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
const url = process.env.SUPABASE_URL, anon = process.env.SUPABASE_ANON_KEY, secret = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !anon || !secret || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('仅允许配置明确的本地 Supabase。')
const options = { auth: { persistSession: false, autoRefreshToken: false } }, admin = createClient(url, secret, options), client = createClient(url, anon, options)
const id = randomUUID(), key = randomBytes(32).toString('base64url'), token = randomBytes(32).toString('hex')
let created = false, userId, assetPath
async function rpc(connection, name, args) { const { data, error } = await connection.rpc(name, args); if (error) throw new Error(`${name}: ${error.message}`); return data }
async function receive(items) {
  const response = await fetch(`${url}/rest/v1/rpc/note_receive`, { method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: token, p_request_id: randomUUID(), p_items: items }) })
  const data = await response.json(); if (!response.ok) throw new Error(`note_receive: ${data.message}`); return data
}
try {
  const space = await rpc(admin, 'admin_create_space', { p_id: id, p_key: key, p_title: '笔记发送接入自检', p_names: ['自检发送者', '自检接收者'] }); created = true
  const auth = await client.auth.signInAnonymously(); if (auth.error) throw auth.error; userId = auth.data.user.id
  await rpc(client, 'space_open', { p_key: key })
  const member = space.members[0].id
  const connection = await rpc(client, 'space_create_note_connection', { p_space: id, p_member: member, p_kind: 'obsidian', p_label: '自检', p_token: token, p_request_id: randomUUID() })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
  const uploaded = await fetch(`${url}/functions/v1/note-assets`, { method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, base64: png }) })
  const upload = await uploaded.json(); assert.equal(uploaded.status, 200, `图片函数: ${JSON.stringify(upload)}`); assetPath = upload.path
  const item = { namespace: 'local-self-check', document_key: randomUUID(), item_key: 'root', title: `消息队列如何保证消息不丢失？（自检-${id}）`, answer_markdown: `参考答案\n\n![图](<learnmate-asset:${assetPath}>)`, source_url: 'obsidian://open?vault=test&file=note', base_revision: null }
  assert.equal((await receive([item])).items[0].status, 'created')
  assert.equal((await receive([item])).items[0].status, 'unchanged')
  let library = await rpc(client, 'space_library', { p_space: id, p_source: null }); assert.equal(library.length, 1); const question = library[0]
  assert.equal(question.learning_states.length, 1)
  assert.ok(question.tags.includes('消息可靠性'))
  assert.ok(question.tag_details.some(tag => tag.name === '消息可靠性' && tag.origin === 'auto'))
  const signed = await client.storage.from('note-assets').createSignedUrl(assetPath, 60); if (signed.error) throw signed.error
  const image = await fetch(signed.data.signedUrl); assert.equal(image.status, 200); assert.equal((await image.arrayBuffer()).byteLength, Buffer.from(png, 'base64').length)
  const changed = { ...item, answer_markdown: '源笔记修改', base_revision: 1 }
  assert.equal((await receive([changed])).items[0].status, 'updated')
  await rpc(client, 'space_save_question', { p_space: id, p_uploader: member, p_id: question.id, p_title: item.title, p_answer: '系统修改', p_tags: ['自检人工标签'], p_source: item.source_url, p_expected_version: 2, p_request_id: randomUUID() })
  const conflicting = { ...item, answer_markdown: '双方修改后选择的源答案', base_revision: 2 }
  assert.equal((await receive([conflicting])).items[0].status, 'conflict')
  const conflicts = await rpc(client, 'space_note_conflicts', { p_space: id }); assert.equal(conflicts.length, 1)
  await rpc(client, 'space_resolve_note_conflict', { p_space: id, p_conflict: conflicts[0].id, p_choice: 'source', p_expected_version: conflicts[0].question_version, p_request_id: randomUUID() })
  library = await rpc(client, 'space_library', { p_space: id, p_source: null }); assert.equal(library[0].answer_markdown, conflicting.answer_markdown); assert.equal(library[0].learning_states[0].stage, 1)
  assert.ok(library[0].tags.includes('自检人工标签')); assert.ok(!library[0].tags.includes('消息可靠性'))
  await rpc(client, 'space_revoke_note_connection', { p_space: id, p_connection: connection.id })
  await assert.rejects(receive([item]), /UNAUTHORIZED/)
  process.stdout.write('真实本地接入通过：连接、私有图片上传读取、自动标签、人工增删保留、重复发送、更新、冲突选择、保留进度与解除连接。\n')
} finally {
  const errors = []
  if (assetPath) { const result = await admin.storage.from('note-assets').remove([assetPath]); if (result.error) errors.push('自检图片') }
  if (created) {
    for (const table of ['note_conflicts', 'note_sources', 'note_connections', 'question_orders', 'question_tag_exclusions', 'question_tags', 'trial_states', 'review_records', 'learning_progress', 'question_uploads', 'schedules', 'tags', 'questions', 'members', 'space_sessions', 'import_batches']) { const result = await admin.from(table).delete().eq('space_id', id); if (result.error) errors.push(table) }
    const result = await admin.from('spaces').delete().eq('id', id); if (result.error) errors.push('自检空间')
  }
  if (userId) { const result = await admin.auth.admin.deleteUser(userId); if (result.error) errors.push('自检匿名会话') }
  if (errors.length) throw new Error('自检清理未完成：' + errors.join('、'))
  process.stdout.write('自检创建的临时空间、题目、图片和匿名会话已清理。\n')
}
