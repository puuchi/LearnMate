import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { decodeRpcResult, rpcContracts, type RpcArgs, type RpcName, type RpcResult } from '../src/lib/types'

const container = `learnmate-contract-${randomUUID()}`
const space = 'cccccccc-0000-4000-8000-000000000001'
const role = 'aaaaaaaa-0000-4000-8000-000000000001'
const question = randomUUID()
let started = false
function docker(args: string[], input?: string) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 })
  if (result.error || result.status !== 0) throw new Error(`isolated database: ${result.error?.message ?? result.stderr}`)
  return result.stdout
}
function sql(input: string) {
  return docker(['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input)
}
function literal(value: unknown, parameter?: string): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) {
    // 根据参数契约区分 jsonb、uuid[] 与 text[]，不能把标签误当 UUID。
    if (parameter === 'p_items') return `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`
    return `array[${value.map(item => literal(item)).join(',')}]::${parameter === 'p_tags' ? 'text' : 'uuid'}[]`
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return `'${String(value).replace(/'/g, "''")}'`
}
const observed = new Set<RpcName>()
function call<K extends RpcName>(name: K, args: RpcArgs<K>): RpcResult<K> {
  const parsed = rpcContracts[name].args.parse(args, name)
  const named = Object.entries(parsed).filter(([, value]) => value !== undefined).map(([key, value]) => `${key} => ${literal(value, key)}`).join(',')
  const output = sql(`begin; set local role authenticated;
    select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
    select 'RPC_RESULT:' || public.${name}(${named})::text; commit;`)
  const line = output.split(/\r?\n/).find(row => row.startsWith('RPC_RESULT:'))
  if (!line) throw new Error(`No contract output for ${name}`)
  observed.add(name)
  return decodeRpcResult(name, JSON.parse(line.slice('RPC_RESULT:'.length)))
}

describe.skipIf(process.env.RUN_DATABASE_CONTRACTS !== '1')('真实 PostgreSQL RPC 返回契约', () => {
  beforeAll(async () => {
    docker(['run', '-d', '--name', container, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', process.env.PG_IMAGE || 'postgres:17-alpine'])
    started = true
    let ready = false
    for (let i = 0; i < 90; i++) {
      const probe = spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { encoding: 'utf8', timeout: 5000 })
      if (probe.status === 0) { ready = true; break }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (!ready) throw new Error('Isolated PostgreSQL did not become ready')
    sql(readFileSync('tests/database/bootstrap.sql', 'utf8'))
    for (const name of readdirSync('supabase/migrations').filter(n => n.endsWith('.sql')).sort()) sql(readFileSync(`supabase/migrations/${name}`, 'utf8'))
    sql(readFileSync('tests/database/current/00_fixture.sql', 'utf8'))
  }, 120_000)
  afterAll(() => { if (started) docker(['rm', '-f', container]) }, 30_000)

  it('所有现行客户端 RPC 的参数名及非空返回都与可执行契约一致', () => {
    expect(call('space_open', { p_key: 'test-space-a-private-link-1234567890' }).members).toHaveLength(2)
    expect(call('space_context', { p_space: space }).id).toBe(space)
    const saved = call('space_save_question', { p_space: space, p_uploader: role, p_id: question, p_title: '契约题', p_answer: '', p_source: null, p_expected_version: null, p_request_id: randomUUID(), p_tags: ['操作系统'] })
    expect(saved.version).toBe(1)
    expect(call('space_library', { p_space: space, p_source: null })[0]?.id).toBe(question)
    const ordered = call('space_question_order', { p_space: space, p_role: role, p_kind: 'library' })
    expect(call('space_save_question_order', { p_space: space, p_role: role, p_kind: 'library', p_ids: [question], p_version: ordered.version }).ids).toEqual([question])
    expect(call('space_mark_learned', { p_space: space, p_role: role, p_question_ids: [question], p_request_id: randomUUID() }).count).toBe(0)
    expect(call('space_tags', { p_space: space })).toEqual(['操作系统'])
    const today = call('space_today', { p_space: space, p_role: role, p_source: role })
    expect(today.items[0]?.can_start).toBe(true)
    const receipt = call('space_submit', { p_space: space, p_role: role, p_question: question, p_rating: 'mastered', p_seen_date: today.business_date, p_expected_version: today.items[0]!.version, p_question_version: saved.version, p_request_id: randomUUID() })
    const again = call('space_again', { p_space: space, p_role: role, p_question: question, p_waiting: true, p_seen_date: today.business_date, p_expected_version: receipt.version, p_request_id: randomUUID() })
    expect(call('space_today', { p_space: space, p_role: role, p_source: role }).last_review?.record_id).toBe(receipt.record_id)
    call('space_undo', { p_space: space, p_role: role, p_record_id: receipt.record_id, p_expected_version: again.version, p_request_id: randomUUID() })
    expect(call('space_confirm_import', { p_space: space, p_uploader: role, p_batch_id: randomUUID(), p_items: [{ id: randomUUID(), title: '导入契约题', answer_markdown: '答', source: '语雀', action: 'create', expected_version: null }], p_learners: [] }).count).toBe(1)
    const schedule = call('space_save_schedule', { p_space: space, p_role: role, p_id: randomUUID(), p_title: '', p_start: '2026-12-04T11:00:00Z', p_end: null, p_member: role, p_expected_version: null, p_request_id: randomUUID() })
    expect(call('space_schedules', { p_space: space, p_start: '2026-12-04T00:00:00Z', p_end: '2026-12-05T00:00:00Z' })[0]?.id).toBe(schedule.id)
    const deletionRequest = randomUUID()
    expect(call('space_delete_schedule', { p_space: space, p_role: role, p_id: schedule.id, p_expected_version: schedule.version, p_request_id: deletionRequest }).deleted).toBe(true)
    expect(call('space_restore_deleted_schedule', { p_space: space, p_role: role, p_delete_request_id: deletionRequest, p_request_id: randomUUID() }).id).toBe(schedule.id)
    const connector = call('space_create_note_connection', { p_space: space, p_member: role, p_kind: 'obsidian', p_label: '契约连接', p_token: 'b'.repeat(64), p_request_id: randomUUID() })
    expect(call('space_note_connections', { p_space: space })[0]?.id).toBe(connector.id)
    expect(call('space_note_conflicts', { p_space: space })).toEqual([])
    const note = { namespace: 'contract-vault', document_key: 'contract-note', item_key: 'root', title: '导入契约题', answer_markdown: '源答案', source_url: 'obsidian://open?vault=v&file=n', base_revision: null }
    sql(`select public.note_receive('${'b'.repeat(64)}','${randomUUID()}','${JSON.stringify([note])}'::jsonb)`)
    const conflict = call('space_note_conflicts', { p_space: space })[0]!
    expect(call('space_resolve_note_conflict', { p_space: space, p_conflict: conflict.id, p_choice: 'system', p_expected_version: conflict.question_version, p_request_id: randomUUID() }).resolved).toBe(true)
    expect(call('space_revoke_note_connection', { p_space: space, p_connection: connector.id }).revoked).toBe(true)
    expect([...observed].sort()).toEqual(Object.keys(rpcContracts).sort())
  }, 60_000)
})
