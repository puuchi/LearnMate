#!/usr/bin/env node
// 数据库自动化测试：真实 PostgreSQL 17（Docker 临时容器），只使用 Node 内置模块。
//
//   node scripts/test-database.mjs            # 跑全部
//   KEEP_DB=1 node scripts/test-database.mjs  # 失败后保留容器，方便手查
//
// 流程：创建随机命名的临时容器 → 等待就绪 → 应用 tests/database/bootstrap.sql
//       → 应用同一份 supabase/migrations/*.sql → 顺序执行 tests/database/*.sql
//       → 并行执行 tests/database/concurrency/*.{a,b}.sql 并 verify
//       → finally 删除自己创建的容器（只删自己这个随机名字的容器）。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const DATABASE_DIR = path.join(ROOT, 'tests', 'database');
const TESTS_DIR = path.join(DATABASE_DIR, 'current');
const CONCURRENCY_DIR = path.join(TESTS_DIR, 'concurrency');

const IMAGE = process.env.PG_IMAGE || 'postgres:17-alpine';
const DB_NAME = 'app_test';
const DB_USER = 'postgres';
const CONTAINER = `pi-desktop-db-test-${randomBytes(4).toString('hex')}`;
const KEEP = process.env.KEEP_DB === '1';

const failures = [];
const passes = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function indent(text) {
  if (!text) return '';
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => `    ${l}`)
    .join('\n');
}

function docker(args, options = {}) {
  return spawnSync('docker', args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 120000,
    maxBuffer: 64 * 1024 * 1024,
    input: options.input,
    env: { ...process.env, PGCLIENTENCODING: 'UTF8' },
  });
}

function psqlArgs() {
  return [
    'exec',
    '-i',
    '-e',
    'PGCLIENTENCODING=UTF8',
    CONTAINER,
    'psql',
    '-h',
    '127.0.0.1',
    '-p',
    '5432',
    '-U',
    DB_USER,
    '-d',
    DB_NAME,
    '-X',
    '--no-psqlrc',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    '-',
  ];
}

function runSqlFile(absPath) {
  const sql = readFileSync(absPath, 'utf8');
  const result = docker(psqlArgs(), { input: sql });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

function runSqlFileAsync(absPath) {
  const sql = readFileSync(absPath, 'utf8');
  return new Promise((resolve) => {
    const child = spawn('docker', psqlArgs(), {
      env: { ...process.env, PGCLIENTENCODING: 'UTF8' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (e) => resolve({ ok: false, status: -1, stdout, stderr: String(e) }));
    child.on('close', (code) =>
      resolve({ ok: code === 0, status: code, stdout, stderr }),
    );
    child.stdin.end(sql);
  });
}

function report(label, result) {
  const out = [result.stdout, result.stderr].filter((s) => s && s.trim() !== '').join('\n');
  log(`\n== ${label}`);
  if (out) log(indent(out));
  if (result.ok) {
    log(`   [ok] ${label}`);
    passes.push(label);
  } else {
    log(`   [FAIL] ${label} (exit ${result.status ?? 'spawn-error'})`);
    if (result.error) log(`   ${String(result.error.message ?? result.error)}`);
    failures.push(label);
  }
  return result.ok;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReady(timeoutMs = 180000) {
  const started = Date.now();
  let lastMessage = '';
  while (Date.now() - started < timeoutMs) {
    const ping = docker(
      ['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', DB_USER, '-d', DB_NAME],
      { timeout: 20000 },
    );
    if (ping.status === 0) {
      const probe = docker(
        [
          'exec',
          '-e',
          'PGCLIENTENCODING=UTF8',
          CONTAINER,
          'psql',
          '-h',
          '127.0.0.1',
          '-U',
          DB_USER,
          '-d',
          DB_NAME,
          '-X',
          '-tAc',
          'select 1',
        ],
        { timeout: 20000 },
      );
      if (probe.status === 0 && (probe.stdout ?? '').trim() === '1') {
        // 官方镜像初始化期间会短暂起一个只听 unix socket 的临时服务；
        // 上面用的是 TCP，再稳一拍即可。
        await sleep(400);
        return true;
      }
      lastMessage = (probe.stderr ?? '').trim();
    } else {
      lastMessage = (ping.stderr ?? '').trim();
    }
    await sleep(700);
  }
  throw new Error(`容器未在 ${Math.round(timeoutMs / 1000)}s 内就绪：${lastMessage}`);
}

function listSql(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'));
}

async function main() {
  const version = docker(['version', '--format', '{{.Server.Version}}'], { timeout: 30000 });
  if (version.status !== 0) {
    log('docker 服务不可用，无法执行真实 PostgreSQL 测试。');
    log(indent((version.stderr ?? '').trim()));
    process.exit(1);
  }
  log(`docker ${(version.stdout ?? '').trim()} · 镜像 ${IMAGE} · 容器 ${CONTAINER}`);

  const create = docker([
    'run',
    '-d',
    '--name',
    CONTAINER,
    '--label',
    'pi-desktop-db-test=1',
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    `POSTGRES_USER=${DB_USER}`,
    '-e',
    `POSTGRES_DB=${DB_NAME}`,
    IMAGE,
  ]);
  if (create.status !== 0) {
    log('创建临时容器失败。');
    log(indent((create.stderr ?? '').trim()));
    process.exit(1);
  }

  try {
    await waitForReady();
    log('容器已就绪。');

    const bootstrap = path.join(DATABASE_DIR, 'bootstrap.sql');
    if (!report('tests/database/bootstrap.sql (auth 仿真，仅测试)', runSqlFile(bootstrap))) {
      throw new Error('bootstrap 失败');
    }

    const migrations = listSql(MIGRATIONS_DIR);
    if (migrations.length === 0) throw new Error('supabase/migrations 下没有 migration');
    for (const file of migrations) {
      if (!report(`supabase/migrations/${file}`, runSqlFile(path.join(MIGRATIONS_DIR, file)))) {
        throw new Error(`migration 失败：${file}`);
      }
    }

    for (const file of listSql(TESTS_DIR)) {
      if (file === 'bootstrap.sql') continue;
      report(`tests/database/${file}`, runSqlFile(path.join(TESTS_DIR, file)));
    }

    if (existsSync(CONCURRENCY_DIR)) {
      const setups = listSql(CONCURRENCY_DIR).filter((f) => f.endsWith('.setup.sql'));
      for (const setup of setups) {
        const name = setup.slice(0, -'.setup.sql'.length);
        const aFile = `${name}.a.sql`;
        const bFile = `${name}.b.sql`;
        const verifyFile = `${name}.verify.sql`;
        const scenario = `tests/database/current/concurrency/${name}`
        if (!report(`${scenario} setup`, runSqlFile(path.join(CONCURRENCY_DIR, setup)))) continue;
        if (!existsSync(path.join(CONCURRENCY_DIR, aFile)) || !existsSync(path.join(CONCURRENCY_DIR, bFile))) {
          failures.push(`${scenario} (缺少 a/b 会话脚本)`);
          log(`   [FAIL] ${scenario} 缺少 a/b 会话脚本`);
          continue;
        }
        log(`\n== ${scenario} 两条会话并行提交`);
        const [ra, rb] = await Promise.all([
          runSqlFileAsync(path.join(CONCURRENCY_DIR, aFile)),
          runSqlFileAsync(path.join(CONCURRENCY_DIR, bFile)),
        ]);
        report(`${scenario} session a`, ra);
        report(`${scenario} session b`, rb);
        if (existsSync(path.join(CONCURRENCY_DIR, verifyFile))) {
          report(`${scenario} verify`, runSqlFile(path.join(CONCURRENCY_DIR, verifyFile)));
        }
      }
    }
  } catch (error) {
    failures.push(`runner: ${String(error.message ?? error)}`);
    log(`\n错误：${String(error.message ?? error)}`);
  } finally {
    if (KEEP) {
      log(`\nKEEP_DB=1：保留容器 ${CONTAINER}（调试后请手动 docker rm -f ${CONTAINER}）`);
    } else {
      const removed = docker(['rm', '-f', CONTAINER], { timeout: 60000 });
      log(
        removed.status === 0
          ? `\n已删除临时容器 ${CONTAINER}。`
          : `\n删除临时容器 ${CONTAINER} 失败：${(removed.stderr ?? '').trim()}`,
      );
    }
  }

  log(`\n通过 ${passes.length} 个测试文件/步骤，失败 ${failures.length} 个。`);
  if (failures.length > 0) {
    for (const f of failures) log(`  FAILED: ${f}`);
    process.exit(1);
  }
  log('全部数据库测试通过。');
}

await main();