// 有数据旧版本 → 追加产品迁移 → 业务链路 → 真实加密备份/隔离恢复。
// 只创建自己的随机容器和 scratch 子目录，不连接任何现有 Supabase/云库。
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { BUSINESS_TABLES, createBackup, restoreBackup } from './lib/backup.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const suffix = randomBytes(5).toString('hex')
const source = `learnmate-upgrade-${suffix}`
const target = `duo-restore-check-upgrade-${suffix}`
const scratch = mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'learnmate-upgrade-'))
const created = []
const S = 'cccccccc-0000-4000-8000-000000000001'
const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'aaaaaaaa-0000-4000-8000-000000000002'
const C = 'aaaaaaaa-0000-4000-8000-000000000003'
const Q = 'dddddddd-0000-4000-8000-000000000001'
const STORE = 'dddddddd-0000-4000-8000-000000000002'
const NEW = 'dddddddd-0500-4000-8000-000000000001'
const SHARED = 'ffffffff-0000-4000-8000-000000000001'
const PERSONAL = 'ffffffff-0000-4000-8000-000000000002'
const REQUEST = 'eeeeeeee-0000-4000-8000-000000000002'
let checks = 0
function docker(args, input) {
  const result = spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 })
  if (result.error || result.status !== 0) throw new Error(`Docker/SQL failed: ${result.error?.message || result.stderr}`)
  return result.stdout
}
function sql(container, text) { return docker(['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], text) }
function json(container, expression) {
  const lines = sql(container, `select 'JSON:' || (${expression})::text;`).split(/\r?\n/)
  const line = lines.find(value => value.startsWith('JSON:'))
  if (!line) throw new Error('No JSON output')
  return JSON.parse(line.slice(5))
}
function rows(container, table, projection = 'to_jsonb(t)') {
  assert.match(table, /^[a-z_]+$/)
  return json(container, `select coalesce(jsonb_agg(${projection} order by to_jsonb(t)),'[]'::jsonb) from public.${table} t`)
}
function check(label, action) { action(); checks++; console.log(`[ok] ${label}`) }
async function start(container) {
  docker(['run', '-d', '--name', container, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', process.env.PG_IMAGE || 'postgres:17-alpine'])
  created.push(container)
  for (let i = 0; i < 120; i++) {
    const ping = spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { encoding: 'utf8', timeout: 5000 })
    if (ping.status === 0) { sql(container, readFileSync(path.join(root, 'tests/database/bootstrap.sql'), 'utf8')); return }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error('Temporary database readiness timeout')
}
function asMember(body) {
  return `begin; select tests.use_today('2026-12-04'); set local role authenticated;
    select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true); ${body} commit;`
}

try {
  await start(source)
  const migrationDir = path.join(root, 'supabase/migrations')
  const migrations = readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort()
  const old = migrations.filter(name => name <= '20261204000200_questions_and_calendar.sql')
  const next = migrations.filter(name => !old.includes(name))
  assert.equal(old.length, 5); assert.ok(next.length >= 2)
  for (const name of old) sql(source, readFileSync(path.join(migrationDir, name), 'utf8'))
  sql(source, readFileSync(path.join(root, 'tests/database/current/00_fixture.sql'), 'utf8'))
  sql(source, `begin; select tests.use_today('2026-12-01'); set local role authenticated;
    select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
    select public.space_save_question('${S}','${A}','${Q}','历史已学题','历史答案','旧来源',null,gen_random_uuid());
    select public.space_mark_learned('${S}','${A}',array['${Q}']::uuid[],gen_random_uuid());
    select tests.review('${S}','${A}','${Q}','mastered');
    select tests.use_today('2026-12-02'); select tests.review('${S}','${A}','${Q}','mastered');
    select public.space_save_question('${S}','${B}','${STORE}','仅入库历史题','','历史笔记',null,'${REQUEST}');
    select public.space_save_schedule('${S}','${A}','${SHARED}','历史共同记录','2026-12-04T11:00Z','2026-12-04T12:00Z',array['${A}','${B}']::uuid[],null,gen_random_uuid());
    select public.space_save_schedule('${S}','${B}','${PERSONAL}','历史个人记录','2026-12-04T13:00Z','2026-12-04T13:30Z',array['${B}']::uuid[],null,gen_random_uuid()); commit;`)
  const before = Object.fromEntries(['questions', 'question_uploads', 'learning_progress', 'review_records', 'import_batches'].map(table => [table, rows(source, table)]))
  const timeBefore = rows(source, 'schedules')
  for (const name of next) { sql(source, readFileSync(path.join(migrationDir, name), 'utf8')); console.log(`Applied ${name}`) }
  for (const table of ['questions', 'question_uploads', 'learning_progress', 'import_batches']) check(`旧 ${table} 全字段原样保留`, () => assert.deepEqual(rows(source, table), before[table]))
  check('旧评价除新增 is_trial=false 外全字段保留', () => assert.deepEqual(rows(source, 'review_records', "to_jsonb(t)-'is_trial'"), before.review_records))
  const timeAfter = rows(source, 'schedules')
  check('旧共同记录拆分为各成员独立行，个人记录不复制', () => assert.equal(timeAfter.length, 3))
  for (const record of timeBefore) {
    const related = record.participant_ids.length > 1 ? timeAfter.filter(row => row.legacy_schedule_id === record.id) : timeAfter.filter(row => row.id === record.id)
    check(`时间 ${record.id} 的归属及起止/标题/版本/审计保留`, () => {
      assert.deepEqual(related.map(row => row.member_id).sort(), [...record.participant_ids].sort())
      assert.ok(related.some(row => row.id === record.id))
      for (const row of related) for (const key of ['title', 'starts_at', 'ends_at', 'version', 'created_by', 'created_at', 'updated_at']) assert.equal(row[key], record[key])
    })
  }
  sql(source, asMember(`select tests.eq((select count(*)::text from public.learning_progress where question_id='${STORE}'),'0','不臆测历史仅入库题的学习意图');
    select tests.ok(public.space_save_question('${S}','${B}','${STORE}','仅入库历史题','','历史笔记',null,'${REQUEST}')='${JSON.stringify(before.import_batches.find(row => row.request_id === REQUEST).response).replaceAll("'", "''")}'::jsonb,'升级后旧请求仍返回原回执');`))
  checks++; console.log('[ok] 历史仅入库语义和旧幂等回执保留')
  // 在升级后的真实库运行最后评价/撤销链（用例自身 rollback，不污染旧快照）。
  sql(source, readFileSync(path.join(root, 'tests/database/current/70_latest_evaluation.sql'), 'utf8'))
  checks++; console.log('[ok] 升级后同日先错后对再撤销完整链')
  sql(source, `select public.admin_add_member('${S}','第三位','#446b9b');`)
  // 使用稳定 ID 便于逐表恢复核对；仅在本次隔离库内调整刚创建的维护端成员。
  sql(source, `update public.members set id='${C}' where space_id='${S}' and nickname='第三位';`)
  sql(source, asMember(`select tests.eq(jsonb_array_length(public.space_open('test-space-a-private-link-1234567890')->'members')::text,'3','第三成员空间可打开');
    select public.space_save_question('${S}','${C}','${NEW}','HashMap 为什么线程不安全？','','新来源',null,gen_random_uuid(),array['操作系统']);
    select public.space_submit('${S}','${A}','${NEW}','unmastered','2026-12-04',0,1,gen_random_uuid(),true);
    select tests.eq((select count(*)::text from public.learning_progress where learner_id='${A}' and question_id='${NEW}'),'0','试答不生成长期进度');
    select public.space_mark_learned('${S}','${A}',array['${NEW}']::uuid[],gen_random_uuid());
    select tests.eq(tests.item('${S}','${A}',null,'${NEW}','pending'),'true','试答后同日加入仍当天待复习');
    select tests.eq(tests.item('${S}','${A}',null,'${NEW}','completed_today'),'false','不追溯试答完成状态');
    select public.space_save_schedule('${S}','${A}',gen_random_uuid(),'','2026-12-04T14:00Z',null,'${C}',null,gen_random_uuid());`))
  checks++; console.log('[ok] 升级后第三成员、空答案、试答后加入与进行中记录')
  sql(source, asMember(`select public.space_save_question('${S}','${C}','${NEW}','HashMap 为什么线程不安全？','','新来源',1,gen_random_uuid(),array['HashMap','操作系统']);
    select tests.ok(exists(select 1 from public.question_tag_exclusions where question_id='${NEW}'),'人工排除有真实数据');
    select tests.ok(exists(select 1 from public.question_tags where question_id='${NEW}' and origin='auto'),'自动标签有真实数据');`))

  const expected = Object.fromEntries(BUSINESS_TABLES.map(table => [table, rows(source, table)]))
  check('新状态不是空表占位', () => { for (const name of ['trial_states', 'tags', 'question_tags']) assert.ok(expected[name].length > 0) })
  const backup = await createBackup({ container: source, backupDir: scratch, password: `upgrade-${suffix}`, migrationsDir: migrationDir, env: process.env })
  await start(target)
  const report = await restoreBackup({ container: target, file: backup.file, password: `upgrade-${suffix}`, env: process.env })
  check('完整新业务表均进入恢复报告', () => assert.equal(report.tables.length, BUSINESS_TABLES.length))
  for (const table of BUSINESS_TABLES) check(`恢复 ${table} 内容逐字段一致`, () => assert.deepEqual(rows(target, table), expected[table]))
  check('旧匿名授权不恢复', () => assert.deepEqual(rows(target, 'space_sessions'), []))
  // 只冻结隔离恢复库的测试时钟，避免验收依赖实际运行日期；不写入备份/生产迁移。
  sql(target, `create or replace function app.business_today() returns date language sql stable set search_path='' as $$ select date '2026-12-04' $$;`)
  sql(target, asMember(`select tests.eq(public.space_open('test-space-a-private-link-1234567890')->>'id','${S}','原私密链接可重新授权');
    select tests.eq((select i->>'pending' from jsonb_array_elements(public.space_today('${S}','${A}',null)->'items') i where i->>'question_id'='${NEW}'),'true','恢复后新加入题仍为待做');
    select tests.eq((select i->>'stage' from jsonb_array_elements(public.space_today('${S}','${A}',null)->'items') i where i->>'question_id'='${Q}'),'2','恢复后历史档位不变');
    select tests.eq((select count(*)::text from public.schedules where member_id='${C}' and ends_at is null),'1','恢复后进行中记录保留');`))
  checks++; console.log('[ok] 恢复后原链接、题单、历史档位与进行中记录可用')
  console.log(`升级及恢复验收通过 ${checks} 项检查。`)
} catch (error) { console.error(error.stack || error.message); process.exitCode = 1 }
finally {
  for (const container of created.reverse()) {
    const result = spawnSync('docker', ['rm', '-f', container], { encoding: 'utf8', timeout: 30_000 })
    if (result.status !== 0) { console.error(`清理失败 ${container}: ${result.stderr}`); process.exitCode = 1 }
  }
  rmSync(scratch, { recursive: true, force: true })
}
