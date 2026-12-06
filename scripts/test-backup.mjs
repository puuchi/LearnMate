#!/usr/bin/env node
// 备份 → 加密 → 恢复 真机演练（两个随机命名临时 postgres 容器，只用 Node 内置模块 + docker）。
//
//   node scripts/test-backup.mjs            # 演练并自动删除自己创建的两个容器
//   KEEP_TEST=1 node scripts/test-backup.mjs  # 出错时保留容器
//
// 流程：
//   1. 源容器：bootstrap.sql（auth 最小 fixture）+ supabase/migrations/*.sql + 新架构样例数据
//      （空间、2 角色、上传关系、独立进度、当天再练、共同日程、导入回执）
//   2. 用 scripts/backup.mjs 的真实实现（PG_CONTAINER 走 docker exec）导出 + 加密
//   3. 恢复目标容器（duo-restore-check-*）：bootstrap.sql 后是空 public，
//      由 restoreBackup 应用包内迁移并灌数据
//   4. 按行内容核对：空间 hash、角色 ID、题库、进度/再练、日程、回执，并确认 space_sessions 未恢复
//   finally 只删除自己创建的两个容器。
//
// 若 supabase/migrations 里还没有新空间架构（public.spaces 等表），脚本以退出码 2 明确
// 报告「等待新 migration」，不做假成功。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackup, decryptPackage, restoreBackup } from './lib/backup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const BOOTSTRAP = path.join(ROOT, 'tests', 'database', 'bootstrap.sql');
const SCRATCH = process.env.PI_SCRATCH_DIR || path.join(os.tmpdir(), 'duo-backup-drill');

const IMAGE = process.env.PG_IMAGE || 'postgres:17-alpine';
const DB = 'app_test';
const USER = 'postgres';
const HEX = randomBytes(3).toString('hex');
const SOURCE_CONTAINER = `duo-backup-source-${HEX}`;
const TARGET_CONTAINER = `duo-restore-check-${HEX}`;
const PASSWORD = `drill-${randomBytes(9).toString('base64url')}`;
const KEEP = process.env.KEEP_TEST === '1';

const steps = [];
const failures = [];

function log(text = '') {
  process.stdout.write(`${text}\n`);
}

function indent(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => `    ${line}`)
    .join('\n');
}

function docker(args, options = {}) {
  return spawnSync('docker', args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 120000,
    maxBuffer: 64 * 1024 * 1024,
    input: options.input,
  });
}

function psqlArgs(container) {
  return [
    'exec',
    '-i',
    '-e',
    'PGCLIENTENCODING=UTF8',
    container,
    'psql',
    '-h',
    '127.0.0.1',
    '-p',
    '5432',
    '-U',
    USER,
    '-d',
    DB,
    '-X',
    '--no-psqlrc',
    '-q',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    '-',
  ];
}

function runSql(container, sql) {
  const result = docker(psqlArgs(container), { input: sql });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
  };
}

function query(container, sql) {
  const result = runSql(container, `${sql}\n`);
  if (!result.ok) throw new Error(`SQL 失败：${result.stderr.split('\n')[0] || '(无输出)'}\nSQL: ${sql.slice(0, 200)}`);
  return result.stdout;
}

function queryJson(container, sql) {
  const raw = query(container, sql);
  if (raw === '') return null;
  return JSON.parse(raw);
}

function asyncDocker(args) {
  return new Promise((resolve) => {
    const child = spawn('docker', args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => (stderr += chunk.toString('utf8')));
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: String(error.message ?? error) }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startContainer(name) {
  const created = docker([
    'run',
    '-d',
    '--name',
    name,
    '--label',
    'pi-desktop-backup-drill=1',
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    `POSTGRES_USER=${USER}`,
    '-e',
    `POSTGRES_DB=${DB}`,
    IMAGE,
  ]);
  if (created.status !== 0) throw new Error(`创建容器 ${name} 失败：${(created.stderr ?? '').trim()}`);
  const started = Date.now();
  while (Date.now() - started < 180000) {
    const ping = docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', USER, '-d', DB], {
      timeout: 20000,
    });
    if (ping.status === 0) {
      const probe = runSql(name, 'select 1;\n');
      if (probe.ok && probe.stdout === '1') {
        await sleep(300);
        return;
      }
    }
    await sleep(700);
  }
  throw new Error(`容器 ${name} 未在 180s 内就绪`);
}

function migrations() {
  if (!existsSync(MIGRATIONS_DIR)) return [];
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.toLowerCase().endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'));
}

function step(label, ok, detail = '') {
  if (ok) {
    steps.push(label);
    log(`   [ok] ${label}`);
  } else {
    failures.push(label);
    log(`   [FAIL] ${label}`);
    if (detail) log(indent(detail));
  }
  return ok;
}

/** 按候选列名解析真实列名，新 migration 用哪种命名都能跑。 */
function resolveColumns(container, table, wanted) {
  const present = queryJson(
    container,
    `select coalesce(json_agg(column_name), '[]'::json)::text from information_schema.columns where table_schema='public' and table_name='${table}'`,
  ) ?? [];
  const has = new Set(present);
  const resolved = {};
  const missing = [];
  for (const [logical, candidates] of Object.entries(wanted)) {
    const found = candidates.find((name) => has.has(name));
    if (found) resolved[logical] = found;
    else missing.push(`${logical}(${candidates.join('|')})`);
  }
  return { columns: resolved, present, missing };
}

function insertRow(container, table, row) {
  const json = JSON.stringify(row);
  // 只列出行里给到的列，保留 created_at 等默认值（jsonb_populate_record 会补 NULL）。
  const keys = Object.keys(row);
  const columnList = keys.map((key) => `"${key}"`).join(', ');
  const sql = `insert into public.${table} (${columnList}) select ${columnList} from jsonb_populate_record(null::public.${table}, $json$${json}$json$::jsonb);`;
  const result = runSql(container, `${sql}\n`);
  if (!result.ok) throw new Error(`插入 ${table} 失败：${result.stderr.split('\n')[0]}\nSQL: ${sql}`);
}

function tableExists(container, table) {
  return query(container, `select to_regclass('public.${table}') is not null;`) === 't';
}

const ID = {
  space: '11111111-1111-4111-8111-111111111111',
  roleA: 'aaaaaaaa-1111-4111-8111-111111111111',
  roleB: 'aaaaaaaa-2222-4222-8222-222222222222',
  question: 'bbbbbbbb-1111-4111-8111-111111111111',
  batch: 'cccccccc-1111-4111-8111-111111111111',
  schedule: 'dddddddd-1111-4111-8111-111111111111',
  scheduleRunning: 'dddddddd-1111-4111-8111-111111111112',
  record: 'eeeeeeee-1111-4111-8111-111111111111',
  requestA: 'ffffffff-1111-4111-8111-111111111111',
};
const KEY_HASH = 'sha256-drill-key-hash-0001';
const TODAY = new Date().toISOString().slice(0, 10);

async function seedNewArchitecture(container) {
  const cols = {};
  const required = ['spaces', 'members', 'questions', 'question_uploads', 'learning_progress', 'review_records', 'schedules', 'import_batches'];
  const missingTables = required.filter((table) => !tableExists(container, table));
  if (missingTables.length > 0) {
    return { ok: false, missingTables };
  }
  cols.spaces = resolveColumns(container, 'spaces', {
    id: ['id'],
    title: ['title'],
    keyHash: ['invite_hash', 'space_key_hash', 'key_hash', 'access_key_hash'],
  });
  cols.members = resolveColumns(container, 'members', {
    id: ['id', 'user_id'],
    space: ['space_id'],
    nickname: ['nickname'],
    color: ['color'],
  });
  cols.questions = resolveColumns(container, 'questions', {
    id: ['id'],
    space: ['space_id'],
    title: ['title'],
    answer: ['answer_markdown', 'answer'],
    source: ['source'],
    version: ['version'],
  });
  cols.uploads = resolveColumns(container, 'question_uploads', {
    space: ['space_id'],
    role: ['member_id', 'role_id'],
    question: ['question_id'],
  });
  cols.progress = resolveColumns(container, 'learning_progress', {
    space: ['space_id'],
    role: ['learner_id', 'member_id', 'role_id'],
    question: ['question_id'],
    version: ['version'],
    firstLearned: ['first_learned_on', 'learned_on'],
    dueDate: ['due_date'],
    again: ['practice_again_on', 'again_on'],
  });
  cols.records = resolveColumns(container, 'review_records', {
    id: ['id'],
    space: ['space_id'],
    role: ['learner_id', 'member_id', 'role_id'],
    actor: ['actor_id'],
    question: ['question_id'],
    request: ['request_id'],
    mode: ['mode'],
    rating: ['rating'],
    questionVersion: ['question_version'],
    businessDate: ['business_date', 'seen_on'],
    seen: ['seen_date'],
    expected: ['expected_version'],
    snapshot: ['before_snapshot'],
    actorSession: ['actor_session_id'],
  });
  cols.schedules = resolveColumns(container, 'schedules', {
    id: ['id'],
    space: ['space_id'],
    title: ['title'],
    startsAt: ['starts_at', 'start_at'],
    endsAt: ['ends_at', 'end_at'],
    member: ['member_id'],
    createdBy: ['created_by'],
  });
  cols.batches = resolveColumns(container, 'import_batches', {
    space: ['space_id'],
    request: ['request_id'],
    payload: ['payload'],
    response: ['response'],
  });

  const blocking = [];
  for (const [table, info] of Object.entries(cols)) {
    if (info.missing.length > 0) blocking.push(`${table}: 缺少 ${info.missing.join(', ')}`);
  }
  if (blocking.length > 0) return { ok: false, blocking };

  insertRow(container, 'spaces', {
    [cols.spaces.columns.id]: ID.space,
    [cols.spaces.columns.title]: '两人学习空间',
    [cols.spaces.columns.keyHash]: KEY_HASH,
  });
  insertRow(container, 'members', {
    [cols.members.columns.id]: ID.roleA,
    [cols.members.columns.space]: ID.space,
    [cols.members.columns.nickname]: '小林',
    [cols.members.columns.color]: '#3366ff',
  });
  insertRow(container, 'members', {
    [cols.members.columns.id]: ID.roleB,
    [cols.members.columns.space]: ID.space,
    [cols.members.columns.nickname]: '小周',
    [cols.members.columns.color]: '#ff6633',
  });
  insertRow(container, 'questions', {
    [cols.questions.columns.id]: ID.question,
    [cols.questions.columns.space]: ID.space,
    [cols.questions.columns.title]: '什么是可重复读？',
    [cols.questions.columns.answer]: '同一事务内多次读取结果一致。',
    [cols.questions.columns.source]: '数据库原理',
    [cols.questions.columns.version]: 1,
  });
  insertRow(container, 'question_uploads', {
    [cols.uploads.columns.space]: ID.space,
    [cols.uploads.columns.role]: ID.roleA,
    [cols.uploads.columns.question]: ID.question,
  });
  insertRow(container, 'learning_progress', {
    [cols.progress.columns.space]: ID.space,
    [cols.progress.columns.role]: ID.roleA,
    [cols.progress.columns.question]: ID.question,
    [cols.progress.columns.version]: 1,
    [cols.progress.columns.firstLearned]: TODAY,
    [cols.progress.columns.dueDate]: TODAY,
    [cols.progress.columns.again]: TODAY,
  });
  insertRow(container, 'review_records', {
    [cols.records.columns.id]: ID.record,
    [cols.records.columns.space]: ID.space,
    [cols.records.columns.role]: ID.roleA,
    [cols.records.columns.actor]: ID.roleA,
    [cols.records.columns.question]: ID.question,
    [cols.records.columns.request]: ID.requestA,
    [cols.records.columns.mode]: 'personal',
    [cols.records.columns.rating]: 'unmastered',
    [cols.records.columns.questionVersion]: 1,
    [cols.records.columns.businessDate]: TODAY,
    [cols.records.columns.seen]: TODAY,
    [cols.records.columns.expected]: 1,
    [cols.records.columns.snapshot]: {},
    [cols.records.columns.actorSession]: ID.requestA,
  });
  insertRow(container, 'schedules', {
    [cols.schedules.columns.id]: ID.schedule,
    [cols.schedules.columns.space]: ID.space,
    [cols.schedules.columns.title]: '一起复习数据库',
    [cols.schedules.columns.startsAt]: `${TODAY}T11:00:00+00:00`,
    [cols.schedules.columns.endsAt]: `${TODAY}T12:00:00+00:00`,
    [cols.schedules.columns.member]: ID.roleA,
    [cols.schedules.columns.createdBy]: ID.roleA,
  });
  // 进行中的时间记录 ends_at 为空，恢复后必须仍然是空（新契约的核心列）。
  insertRow(container, 'schedules', {
    [cols.schedules.columns.id]: ID.scheduleRunning,
    [cols.schedules.columns.space]: ID.space,
    [cols.schedules.columns.title]: '',
    [cols.schedules.columns.startsAt]: `${TODAY}T13:00:00+00:00`,
    [cols.schedules.columns.endsAt]: null,
    [cols.schedules.columns.member]: ID.roleB,
    [cols.schedules.columns.createdBy]: ID.roleA,
  });
  insertRow(container, 'import_batches', {
    [cols.batches.columns.space]: ID.space,
    [cols.batches.columns.request]: ID.batch,
    [cols.batches.columns.payload]: { drill: true, items: 1 },
    [cols.batches.columns.response]: { count: 1, learned_count: 1 },
  });
  return { ok: true, cols };
}

function check(label, sql, expected, container) {
  let actual;
  try {
    actual = query(container, sql);
  } catch (error) {
    return step(label, false, String(error.message ?? error));
  }
  return step(`${label}（期望 ${expected}，实际 ${actual}）`, String(actual) === String(expected));
}

async function main() {
  log(`备份恢复演练 · 镜像 ${IMAGE} · 源 ${SOURCE_CONTAINER} · 目标 ${TARGET_CONTAINER}`);
  const version = docker(['version', '--format', '{{.Server.Version}}'], { timeout: 30000 });
  if (version.status !== 0) {
    log('docker 不可用，无法做真实演练。');
    return 1;
  }
  mkdirSync(SCRATCH, { recursive: true });
  log(`临时目录：${SCRATCH}`);
  // PG_CONTAINER 模式下用 PG_DATABASE/PG_USER 指定容器内的库与账号（口令走容器本地认证）。
  const clientEnv = { ...process.env, PG_DATABASE: DB, PG_USER: USER };

  const migrationFiles = migrations();
  if (migrationFiles.length === 0) {
    log('supabase/migrations 下没有 migration。');
    return 1;
  }

  let sourceReady = false;
  let targetReady = false;
  let reportPath = null;
  try {
    log('\n== 启动源容器并建 schema');
    await startContainer(SOURCE_CONTAINER);
    sourceReady = true;
    step('源容器就绪', true);
    const bootstrap = runSql(SOURCE_CONTAINER, readFileSync(BOOTSTRAP, 'utf8'));
    if (!step('tests/database/bootstrap.sql（auth 最小 fixture）', bootstrap.ok, bootstrap.stderr)) {
      throw new Error('bootstrap 失败');
    }
    for (const file of migrationFiles) {
      const result = runSql(SOURCE_CONTAINER, readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      if (!step(`migration ${file}`, result.ok, result.stderr)) throw new Error(`migration 失败：${file}`);
    }

    log('\n== 写入新架构样例数据');
    const seeded = await seedNewArchitecture(SOURCE_CONTAINER);
    if (!seeded.ok) {
      log('');
      log('新空间架构尚未落盘，演练无法继续（不做假成功）。');
      if (seeded.missingTables) log(`  缺少表：${seeded.missingTables.join(', ')}`);
      if (seeded.blocking) for (const item of seeded.blocking) log(`  列不匹配：${item}`);
      log('  等父代理的新 migration 落盘后重跑：node scripts/test-backup.mjs');
      rmSync(SCRATCH, { recursive: true, force: true });
      return 2;
    }
    step('样例数据写入（空间/2 角色/上传/进度+再练/回执/日程）', true);

    const sourceCounts = queryJson(
      SOURCE_CONTAINER,
      `select json_object_agg(t, c)::text from (
         select 'spaces' t, count(*) c from public.spaces union all
         select 'members', count(*) from public.members union all
         select 'questions', count(*) from public.questions union all
         select 'question_uploads', count(*) from public.question_uploads union all
         select 'learning_progress', count(*) from public.learning_progress union all
         select 'review_records', count(*) from public.review_records union all
         select 'schedules', count(*) from public.schedules union all
         select 'import_batches', count(*) from public.import_batches) x`,
    );
    log(`  源库行数：${JSON.stringify(sourceCounts)}`);

    log('\n== 真实导出 + 加密');
    const backupDir = path.join(SCRATCH, 'backups');
    const backup = await createBackup({
      container: SOURCE_CONTAINER,
      backupDir,
      password: PASSWORD,
      keep: 7,
      label: 'drill',
      migrationsDir: MIGRATIONS_DIR,
      env: clientEnv,
      now: new Date(),
    });
    step(`加密包 ${backup.name}（${backup.size} 字节）`, true);
    step(
      `清单行数一致 ${JSON.stringify(Object.fromEntries(backup.tables.map((t) => [t.name, t.rows])))}`,
      backup.tables.every((t) => Number(sourceCounts?.[t.name] ?? 0) === t.rows),
    );
    const bundle = decryptPackage(readFileSync(backup.file), PASSWORD);
    step(`包内 migrations 与仓库一致（${bundle.migrations.length} 个）`, bundle.migrations.length === migrationFiles.length);
    step('包内不含 space_sessions 数据', !bundle.data.sql.includes('COPY public.space_sessions'));

    log('\n== 启动隔离恢复目标（空 public）');
    await startContainer(TARGET_CONTAINER);
    targetReady = true;
    const targetBootstrap = runSql(TARGET_CONTAINER, readFileSync(BOOTSTRAP, 'utf8'));
    if (!step('目标容器 bootstrap（auth 最小 fixture）', targetBootstrap.ok, targetBootstrap.stderr)) {
      throw new Error('目标 bootstrap 失败');
    }
    const restored = await restoreBackup(
      { file: backup.file, password: PASSWORD, container: TARGET_CONTAINER, env: clientEnv },
      {},
    );
    step(`空库恢复：应用包内迁移 ${restored.migrationsApplied.length} 个`, restored.migrationsApplied.length > 0);
    step(
      `恢复后行数核对 ${restored.tables.map((t) => `${t.name}=${t.restoredRows}`).join(', ')}`,
      restored.tables.every((t) => t.ok),
    );

    log('\n== 按内容核对（角色 ID / 空间 hash / 题单 / 再练 / 日程 / 回执）');
    const memberCol = seeded.cols.members.columns.id;
    const spacesHash = seeded.cols.spaces.columns.keyHash;
    check('空间 hash 保留', `select count(*) from public.spaces where ${spacesHash} = '${KEY_HASH}';`, '1', TARGET_CONTAINER);
    check(
      '两个角色 ID 保留',
      `select count(*) from public.members where ${memberCol} in ('${ID.roleA}','${ID.roleB}');`,
      '2',
      TARGET_CONTAINER,
    );
    check(
      '角色昵称保留',
      `select count(*) from public.members where ${seeded.cols.members.columns.nickname} in ('小林','小周');`,
      '2',
      TARGET_CONTAINER,
    );
    check(
      '题单题目保留',
      `select ${seeded.cols.questions.columns.title} from public.questions where ${seeded.cols.questions.columns.id} = '${ID.question}';`,
      '什么是可重复读？',
      TARGET_CONTAINER,
    );
    check(
      '上传关系保留',
      `select count(*) from public.question_uploads where ${seeded.cols.uploads.columns.role} = '${ID.roleA}';`,
      '1',
      TARGET_CONTAINER,
    );
    check(
      '独立进度 + 当天再练保留',
      `select count(*) from public.learning_progress where ${seeded.cols.progress.columns.role} = '${ID.roleA}' and ${seeded.cols.progress.columns.again} = '${TODAY}';`,
      '1',
      TARGET_CONTAINER,
    );
    check(
      '评价记录 actor_session_id（opaque uuid）保留',
      `select count(*) from public.review_records where ${seeded.cols.records.columns.actorSession} = '${ID.requestA}';`,
      '1',
      TARGET_CONTAINER,
    );
    check(
      '成员时间记录（归属成员）保留',
      `select count(*) from public.schedules where ${seeded.cols.schedules.columns.title} = '一起复习数据库' and ${seeded.cols.schedules.columns.member} = '${ID.roleA}';`,
      '1',
      TARGET_CONTAINER,
    );
    check(
      '进行中的时间记录恢复后仍无结束时间',
      `select count(*) from public.schedules where ${seeded.cols.schedules.columns.id} = '${ID.scheduleRunning}' and ${seeded.cols.schedules.columns.endsAt} is null;`,
      '1',
      TARGET_CONTAINER,
    );
    check(
      '导入幂等回执保留',
      `select count(*) from public.import_batches where ${seeded.cols.batches.columns.request} = '${ID.batch}';`,
      '1',
      TARGET_CONTAINER,
    );
    check('会话授权不恢复（space_sessions 为空）', 'select count(*) from public.space_sessions;', '0', TARGET_CONTAINER);
    check(
      'identity 序列不落后于数据',
      `select case when coalesce((select last_value from pg_catalog.pg_sequences where sequencename like 'review_records%' limit 1), 0) >= 1 then 'ok' else 'behind' end;`,
      'ok',
      TARGET_CONTAINER,
    );

    const report = {
      generatedAt: new Date().toISOString(),
      image: IMAGE,
      sourceContainer: SOURCE_CONTAINER,
      targetContainer: TARGET_CONTAINER,
      backupFile: path.basename(backup.file),
      backupSize: backup.size,
      backupSha256: backup.sha256,
      migrations: bundle.migrations.map((m) => m.name),
      rows: sourceCounts,
      checks: steps,
      failures,
    };
    reportPath = path.join(SCRATCH, `restore-drill-${HEX}.json`);
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    return failures.length === 0 ? 0 : 1;
  } finally {
    if (failures.length > 0 && KEEP) {
      log(`\nKEEP_TEST=1：保留容器 ${SOURCE_CONTAINER} / ${TARGET_CONTAINER}`);
    } else {
      for (const name of [TARGET_CONTAINER, SOURCE_CONTAINER]) {
        if (!(name === SOURCE_CONTAINER && !sourceReady) && !(name === TARGET_CONTAINER && !targetReady)) {
          await asyncDocker(['rm', '-f', name]);
        }
      }
      log('\n已删除自己创建的两个临时容器。');
    }
    if (reportPath) log(`演练报告：${reportPath}`);
    if (failures.length > 0) {
      log(`\n失败 ${failures.length} 项：`);
      for (const item of failures) log(`  - ${item}`);
    } else if (steps.length === 0) {
      log('\n演练未执行到检查步骤。');
    } else {
      log(`\n全部 ${steps.length} 项检查通过。`);
    }
  }
}

const code = await main();
process.exit(code);