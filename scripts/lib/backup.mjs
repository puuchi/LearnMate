#!/usr/bin/env node
// 双人学习备份/恢复核心库（只用 Node 内置模块，零新依赖）。
//
// 加密包（.duobk）二进制布局，全部小端无关的定长头：
//   [0..9)   magic  'DUOBACKUP'
//   [9]      formatVersion (1)
//   [10..42) salt  32 字节，每个包独立随机
//   [42..54) iv    12 字节，每个包独立随机
//   [54..-16) AES-256-GCM 密文 = gzip(JSON 清单+数据)
//   [-16..)   GCM tag（头部作为 AAD，被一起认证）
// 密钥：scrypt(password, salt, 32, N=32768,r=8,p=1)。
//
// JSON 清单同时包含：格式版本、创建时间、源信息、业务表数据 SQL（一次 pg_dump）、
// 每张表的行数/SHA256、identity 序列当前值、supabase/migrations 全文及 SHA256。

import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { collectNoteAssets, extractNoteAssets, verifyNoteAssets } from './note-assets-backup.mjs';

export const FORMAT_NAME = 'duo-study-backup';
export const FORMAT_VERSION = 1;
export const PACKAGE_MAGIC = Buffer.from('DUOBACKUP', 'ascii');
export const PACKAGE_EXTENSION = '.duobk';
export const FILE_PREFIX = 'duo-study-backup-';
export const INDEX_FILE = 'duo-study-backup-index.json';
export const LAST_SUCCESS_FILE = 'duo-study-backup-last-success.txt';
export const DEFAULT_KEEP = 7;
export const DEFAULT_DOCKER_IMAGE = 'postgres:17-alpine';

// 业务表清单包含正式学习、试答、标签与单成员时间记录；不备份会话授权。
// 恢复后由私密链接重新授权。此清单是备份范围的可执行权威。
export const BUSINESS_TABLES = Object.freeze([
  'spaces',
  'members',
  'questions',
  'question_uploads',
  'learning_progress',
  'review_records',
  'schedules',
  'import_batches',
  'trial_states',
  'tags',
  'question_tags',
  'question_tag_exclusions',
  'question_orders',
  'schedule_delete_undos',
  'note_sources',
  'note_conflicts',
  'note_connections',
]);

// 永不进入备份的表（会话授权 / Supabase 托管 schema）。
export const EXCLUDED_TABLES = Object.freeze(['space_sessions']);

// 恢复目标命名要求：只允许隔离的本地演练库/容器。
export const RESTORE_CONTAINER_PATTERN = /^duo-restore-check-[a-z0-9][a-z0-9_.-]*$/i;
export const RESTORE_DATABASE_PATTERN = /^duo[-_]restore[-_]check([-_].*)?$/i;
export const PROTECTED_TARGET_PATTERN = /(supabase_db_)|(^duo-study$)|(^duostudy$)|(^duo_study$)|(^postgres$)|(^template\d?$)/i;
export const LOCAL_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal']);

const SALT_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const HEADER_BYTES = PACKAGE_MAGIC.length + 1 + SALT_BYTES + IV_BYTES; // 54
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export class BackupError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
    this.details = details;
  }
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                             */
/* ------------------------------------------------------------------ */

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function stamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function packageNamePattern(prefix = FILE_PREFIX) {
  return new RegExp(
    `^${escapeRegExp(prefix)}\\d{8}T\\d{6}Z(-\\d{1,2})?${escapeRegExp(PACKAGE_EXTENSION)}$`,
  );
}

// 只认本脚本自己命名的成功包，绝不碰目录里的其他文件。
export function isOwnPackageName(name, prefix = FILE_PREFIX) {
  return packageNamePattern(prefix).test(String(name ?? ''));
}

export function firstLine(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] ?? '';
}

function assertIdentifier(name, label = '表名') {
  if (!IDENTIFIER.test(String(name ?? ''))) {
    throw new BackupError('CONFIG', `${label}不合法：${JSON.stringify(name)}`);
  }
  return name;
}

export function normalizeTableList(input) {
  const list = Array.isArray(input)
    ? input
    : typeof input === 'string' && input.trim() !== ''
      ? input.split(',')
      : BUSINESS_TABLES;
  const out = [];
  for (const raw of list) {
    const name = String(raw).trim().replace(/^public\./i, '');
    if (name === '') continue;
    assertIdentifier(name);
    if (EXCLUDED_TABLES.includes(name)) {
      throw new BackupError('CONFIG', `表 ${name} 不在备份范围（会话授权不备份，恢复后由私密链接重建）`);
    }
    if (!out.includes(name)) out.push(name);
  }
  if (out.length === 0) throw new BackupError('CONFIG', '业务表清单为空');
  return out;
}

/* ------------------------------------------------------------------ */
/* 加密 / 解密                                                          */
/* ------------------------------------------------------------------ */

export function deriveKey(password, salt) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new BackupError('CONFIG', '缺少备份密码');
  }
  return scryptSync(Buffer.from(password, 'utf8'), salt, KEY_BYTES, SCRYPT_OPTIONS);
}

export function encryptPackage(bundle, password) {
  const plain = gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8'), { level: 9 });
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = deriveKey(password, salt);
  const header = Buffer.concat([PACKAGE_MAGIC, Buffer.from([FORMAT_VERSION]), salt, iv]);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, ciphertext, tag]);
}

export function decryptPackage(buffer, password) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  if (buf.length < HEADER_BYTES + TAG_BYTES) {
    throw new BackupError('CORRUPT_PACKAGE', '备份文件过短，不是有效的加密包');
  }
  const magic = buf.subarray(0, PACKAGE_MAGIC.length);
  if (!magic.equals(PACKAGE_MAGIC)) {
    throw new BackupError('BAD_MAGIC', '文件头不是 DUOBACKUP 加密包');
  }
  const version = buf[PACKAGE_MAGIC.length];
  if (version !== FORMAT_VERSION) {
    throw new BackupError('UNSUPPORTED_VERSION', `不支持的备份格式版本：${version}`);
  }
  const header = buf.subarray(0, HEADER_BYTES);
  const salt = buf.subarray(PACKAGE_MAGIC.length + 1, PACKAGE_MAGIC.length + 1 + SALT_BYTES);
  const iv = buf.subarray(PACKAGE_MAGIC.length + 1 + SALT_BYTES, HEADER_BYTES);
  const tag = buf.subarray(buf.length - TAG_BYTES);
  const ciphertext = buf.subarray(HEADER_BYTES, buf.length - TAG_BYTES);
  const key = deriveKey(password, salt);
  let compressed;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BackupError(
      'BAD_PASSWORD_OR_TAMPERED',
      '解密失败：备份密码错误，或加密包被篡改/损坏（AES-256-GCM 认证失败）',
    );
  }
  let json;
  try {
    json = JSON.parse(gunzipSync(compressed).toString('utf8'));
  } catch {
    throw new BackupError('CORRUPT_PACKAGE', '加密包内容解压或解析失败');
  }
  return json;
}

/* ------------------------------------------------------------------ */
/* pg_dump 输出分析：每张表的行数与 SHA256、序列 setval                    */
/* ------------------------------------------------------------------ */

export function analyzeDataSql(sqlText) {
  const lines = String(sqlText ?? '').split(/\r?\n/);
  const tables = [];
  const sequences = [];
  let current = null;
  for (const line of lines) {
    if (current) {
      if (line === '\\.') {
        tables.push({
          name: current.name,
          rows: current.rows,
          sha256: current.hash.digest('hex'),
        });
        current = null;
        continue;
      }
      current.rows += 1;
      current.hash.update(line);
      current.hash.update('\n');
      continue;
    }
    const copy = /^COPY\s+(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s*\(.*\)\s*FROM\s+stdin;\s*$/i.exec(line);
    if (copy) {
      current = { name: copy[1], rows: 0, hash: createHash('sha256') };
      continue;
    }
    const setval = /^SELECT\s+pg_catalog\.setval\(\s*'"?public"?\."?([a-z_][a-z0-9_]*)"?'\s*,\s*(-?\d+)\s*,\s*(true|false)\s*\);/i.exec(line);
    if (setval) {
      sequences.push({ sequence: setval[1], lastValue: Number(setval[2]), isCalled: setval[3] === 'true' });
    }
  }
  if (current) {
    throw new BackupError('DUMP_MALFORMED', `pg_dump 输出里 COPY 块 ${current.name} 未正常结束`);
  }
  return { tables, sequences };
}

export function buildSequenceFixupSql(sequences) {
  const statements = [];
  for (const item of sequences ?? []) {
    const rel = `public.${assertIdentifier(item.sequence, '序列名')}`;
    const value = Number.isFinite(Number(item.lastValue)) ? Math.trunc(Number(item.lastValue)) : 0;
    const called = item.isCalled === false ? 'false' : 'true';
    statements.push(
      [
        'do $$',
        'declare v bigint;',
        'begin',
        `  if to_regclass('${rel}') is null then`,
        `    raise notice '跳过的序列（目标库不存在）：${rel}';`,
        '    return;',
        '  end if;',
        `  execute 'select last_value from ${rel}' into v;`,
        `  perform setval('${rel}', greatest(coalesce(v, 0), ${value}), ${called});`,
        'end $$;',
      ].join('\n'),
    );
  }
  return statements.join('\n');
}

/* ------------------------------------------------------------------ */
/* 清单校验                                                             */
/* ------------------------------------------------------------------ */

export function verifyBundle(bundle) {
  const errors = [];
  const warnings = [];
  if (!bundle || typeof bundle !== 'object') {
    return { ok: false, errors: ['清单不是对象'], warnings, tables: [], migrations: [] };
  }
  if (bundle.format !== FORMAT_NAME) errors.push(`格式标识不符：${bundle.format}`);
  if (bundle.formatVersion !== FORMAT_VERSION) {
    errors.push(`格式版本不符：${bundle.formatVersion}（当前支持 ${FORMAT_VERSION}）`);
  }
  const tables = Array.isArray(bundle.tables) ? bundle.tables : [];
  const migrations = Array.isArray(bundle.migrations) ? bundle.migrations : [];
  const dataSql = typeof bundle.data?.sql === 'string' ? bundle.data.sql : '';
  errors.push(...verifyNoteAssets(dataSql, bundle.noteAssets));
  if (dataSql === '') errors.push('缺少数据 SQL');
  if (typeof bundle.data?.sha256 !== 'string') {
    errors.push('缺少数据 SHA256');
  } else if (sha256(dataSql) !== bundle.data.sha256) {
    errors.push('数据 SQL 的 SHA256 与清单不符');
  }
  for (const migration of migrations) {
    if (typeof migration?.sql !== 'string') {
      errors.push(`迁移缺少正文：${migration?.name ?? '<unnamed>'}`);
      continue;
    }
    if (sha256(migration.sql) !== migration.sha256) {
      errors.push(`迁移 SHA256 不符：${migration.name}`);
    }
    if (!/^[A-Za-z0-9_.-]+\.sql$/.test(String(migration.name ?? ''))) {
      errors.push(`迁移文件名不安全：${migration.name}`);
    }
  }
  if (migrations.length === 0) errors.push('清单里没有任何迁移');
  const names = migrations.map((m) => m.name);
  if (new Set(names).size !== names.length) errors.push('迁移文件名重复');

  let analysis = { tables: [], sequences: [] };
  if (dataSql !== '') {
    try {
      analysis = analyzeDataSql(dataSql);
    } catch (error) {
      errors.push(`数据 SQL 无法解析：${error.message}`);
    }
  }
  const seen = new Map(analysis.tables.map((t) => [t.name, t]));
  for (const table of tables) {
    const actual = seen.get(table.name);
    if (!actual) {
      errors.push(`清单登记的表在数据里缺失：${table.name}`);
      continue;
    }
    if (Number(table.rows) !== actual.rows) {
      errors.push(`表 ${table.name} 行数不符：清单 ${table.rows}，数据 ${actual.rows}`);
    }
    if (table.sha256 !== actual.sha256) {
      errors.push(`表 ${table.name} 的 SHA256 与数据不符`);
    }
    seen.delete(table.name);
  }
  for (const extra of seen.keys()) {
    warnings.push(`数据里出现了清单未登记的表：${extra}`);
  }
  const memorySequences = new Map(
    (analysis.sequences ?? []).map((s) => [s.sequence, `${s.lastValue}:${s.isCalled}`]),
  );
  for (const seq of Array.isArray(bundle.sequences) ? bundle.sequences : []) {
    const key = memorySequences.get(seq.sequence);
    if (key === undefined) {
      warnings.push(`清单登记的序列在数据里没有 setval：${seq.sequence}`);
    } else if (key !== `${seq.lastValue}:${seq.isCalled === false ? 'false' : 'true'}`) {
      warnings.push(`序列 ${seq.sequence} 的清单值与数据 setval 不一致（以数据为准）`);
    }
  }
  return { ok: errors.length === 0, errors, warnings, tables: analysis.tables, migrations };
}

/* ------------------------------------------------------------------ */
/* migrations 收集                                                     */
/* ------------------------------------------------------------------ */

export function collectMigrations(dir) {
  if (!dir || !fs.existsSync(dir)) {
    throw new BackupError('CONFIG', `找不到 migrations 目录：${dir ?? '(未设置)'}`);
  }
  const names = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'));
  if (names.length === 0) throw new BackupError('NO_MIGRATIONS', `migrations 目录为空：${dir}`);
  return names.map((name) => {
    const sql = fs.readFileSync(path.join(dir, name), 'utf8');
    return { name, sha256: sha256(sql), bytes: Buffer.byteLength(sql, 'utf8'), sql };
  });
}

/* ------------------------------------------------------------------ */
/* 连接与客户端（本机 pg_dump/psql 优先，否则 postgres 镜像当客户端）       */
/* ------------------------------------------------------------------ */

export function parseDatabaseUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new BackupError('CONFIG', '数据库连接串无法解析（应为 postgres://user:pass@host:port/db）');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) {
    throw new BackupError('CONFIG', `连接串协议必须是 postgres://，实际 ${url.protocol}`);
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  return {
    host: url.hostname || '127.0.0.1',
    port: url.port || '5432',
    user: decodeURIComponent(url.username || 'postgres'),
    password: url.password ? decodeURIComponent(url.password) : '',
    database: database || 'postgres',
    sslmode: url.searchParams.get('sslmode') ?? undefined,
  };
}

export function rewriteDockerHost(host) {
  const h = String(host ?? '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return 'host.docker.internal';
  return h;
}

function hasProgram(program) {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [program], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  return probe.status === 0 && String(probe.stdout ?? '').trim() !== '';
}

export function hasDocker() {
  const probe = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  return probe.status === 0;
}

export function resolvePgClient(config = {}, env = process.env) {
  const image = config.dockerImage ?? env.BACKUP_DOCKER_IMAGE ?? DEFAULT_DOCKER_IMAGE;
  if (config.container) {
    return {
      kind: 'container',
      container: config.container,
      image,
      env,
      label: `docker exec ${config.container}`,
    };
  }
  if (!config.databaseUrl) {
    throw new BackupError('CONFIG', '缺少 BACKUP_DATABASE_URL（或设置 PG_CONTAINER 指向受信任的本地容器）');
  }
  const parts = parseDatabaseUrl(config.databaseUrl);
  if (hasProgram('pg_dump') && hasProgram('psql')) {
    return { kind: 'local', parts, image, env, label: `本机 pg_dump · ${parts.host}:${parts.port}/${parts.database}` };
  }
  if (!hasDocker()) {
    throw new BackupError(
      'CONFIG',
      '本机没有 pg_dump/psql，也没有可用的 Docker；请安装 PostgreSQL 客户端或先启动 Docker',
    );
  }
  return {
    kind: 'docker',
    parts: { ...parts, host: rewriteDockerHost(parts.host) },
    image,
    env,
    label: `${image} 客户端 · ${parts.host}:${parts.port}/${parts.database}`,
  };
}

// 密码只走环境变量，绝不进命令行参数。
export function buildPgInvocation(client, program, args, env = process.env) {
  const pgEnv = {};
  if (client.parts) {
    pgEnv.PGHOST = client.parts.host;
    pgEnv.PGPORT = client.parts.port;
    pgEnv.PGUSER = client.parts.user;
    pgEnv.PGDATABASE = client.parts.database;
    if (client.parts.password) pgEnv.PGPASSWORD = client.parts.password;
    if (client.parts.sslmode) pgEnv.PGSSLMODE = client.parts.sslmode;
  } else {
    pgEnv.PGHOST = env.PG_HOST ?? '127.0.0.1';
    pgEnv.PGPORT = env.PG_PORT ?? '5432';
    pgEnv.PGUSER = env.PG_USER ?? 'postgres';
    pgEnv.PGDATABASE = env.PG_DATABASE ?? 'postgres';
    if (env.PGPASSWORD) pgEnv.PGPASSWORD = env.PGPASSWORD;
    if (env.PGSSLMODE) pgEnv.PGSSLMODE = env.PGSSLMODE;
  }
  pgEnv.PGCLIENTENCODING = 'UTF8';
  pgEnv.PGCONNECT_TIMEOUT = pgEnv.PGCONNECT_TIMEOUT ?? '20';
  if (client.kind === 'local') {
    return { command: program, args: [...args], env: { ...env, ...pgEnv } };
  }
  const forwarded = [];
  for (const [key, value] of Object.entries(pgEnv)) {
    if (key === 'PGPASSWORD') forwarded.push('-e', 'PGPASSWORD');
    else forwarded.push('-e', `${key}=${value}`);
  }
  if (client.kind === 'container') {
    return {
      command: 'docker',
      args: ['exec', '-i', ...forwarded, client.container, program, ...args],
      env: { ...env, ...pgEnv },
    };
  }
  return {
    command: 'docker',
    args: [
      'run',
      '--rm',
      '-i',
      '--add-host=host.docker.internal:host-gateway',
      ...forwarded,
      client.image,
      program,
      ...args,
    ],
    env: { ...env, ...pgEnv },
  };
}

export function runSpawn(invocation, options = {}) {
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let size = 0;
    let settled = false;
    let child;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      child = spawn(invocation.command, invocation.args, {
        env: invocation.env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      done({ code: -1, stdout: '', stderr: String(error.message ?? error) });
      return;
    }
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > (options.maxBytes ?? 512 * 1024 * 1024)) {
        child.kill();
      }
      out.push(chunk);
    });
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => {
      done({ code: -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err), error });
    });
    child.on('close', (code) => {
      done({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    });
    if (options.stdin === undefined || options.stdin === null) child.stdin.end();
    else child.stdin.end(options.stdin);
  });
}

export function createPgRunners(client) {
  const psqlBase = ['-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  const runEnv = client.env ?? process.env;
  return {
    client,
    async pgDump(args) {
      const result = await runSpawn(buildPgInvocation(client, 'pg_dump', args, runEnv));
      return { code: result.code, stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') };
    },
    async pgQuery(sql) {
      const result = await runSpawn(
        buildPgInvocation(client, 'psql', [...psqlBase, '-A', '-t', '-c', sql], runEnv),
      );
      return { code: result.code, stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') };
    },
    async pgApply(sql) {
      const result = await runSpawn(
        buildPgInvocation(client, 'psql', [...psqlBase, '-1', '-f', '-'], runEnv),
        { stdin: sql },
      );
      return { code: result.code, stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') };
    },
  };
}

async function mustQuery(runners, sql, label) {
  const result = await runners.pgQuery(sql);
  if (result.code !== 0) {
    throw new BackupError('QUERY_FAILED', `${label}失败：${firstLine(result.stderr)}`);
  }
  return String(result.stdout ?? '').trim();
}

function parseJsonOutput(text, label) {
  const raw = String(text ?? '').trim();
  if (raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    throw new BackupError('QUERY_FAILED', `${label}返回的不是 JSON：${firstLine(raw)}`);
  }
}

/* ------------------------------------------------------------------ */
/* 查询片段                                                             */
/* ------------------------------------------------------------------ */

export function serverInfoSql() {
  return `select json_build_object('serverVersion', current_setting('server_version'), 'database', current_database(), 'user', current_user)::text`;
}

export function listPublicTablesSql() {
  return `select coalesce(json_agg(t.table_name order by t.table_name), '[]'::json)::text from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE'`;
}

export function ownedSequencesSql(tables) {
  const list = (tables ?? []).map((t) => `'${assertIdentifier(t)}'`).join(', ');
  return [
    'select coalesce(json_agg(json_build_object(',
    "  'table', t.relname, 'sequence', s.relname, 'lastValue', coalesce(pg_catalog.pg_sequence_last_value(s.oid), 0),",
    "  'isCalled', true)",
    ' order by t.relname, s.relname), \'[]\'::json)::text',
    'from pg_catalog.pg_depend d',
    "join pg_catalog.pg_class s on s.oid = d.objid and s.relkind = 'S'",
    'join pg_catalog.pg_class t on t.oid = d.refobjid',
    'join pg_catalog.pg_namespace n on n.oid = t.relnamespace',
    "where d.deptype in ('a', 'i') and n.nspname = 'public'",
    `  and t.relname = any (array[${list}]::text[])`,
  ].join('\n');
}

export function rowCountsSql(tables) {
  const list = (tables ?? []).map((t) => assertIdentifier(t));
  if (list.length === 0) return `select '{}'::json::text`;
  const parts = list.map(
    (t) => `select '${t}'::text as table_name, count(*)::bigint as rows from public.${t}`,
  );
  return `select coalesce(json_object_agg(x.table_name, x.rows), '{}'::json)::text from (${parts.join(' union all ')}) x`;
}

/* ------------------------------------------------------------------ */
/* 索引（成功记录 / 最近成功时间）                                        */
/* ------------------------------------------------------------------ */

export function indexFilePath(dir) {
  return path.join(dir, INDEX_FILE);
}

export function readIndex(dir) {
  const file = indexFilePath(dir);
  if (!fs.existsSync(file)) return { version: 1, lastSuccess: null, backups: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      version: 1,
      lastSuccess: parsed.lastSuccess ?? null,
      backups: Array.isArray(parsed.backups) ? parsed.backups : [],
    };
  } catch {
    // 索引损坏不影响已有加密包；重建索引但绝不删文件。
    return { version: 1, lastSuccess: null, backups: [] };
  }
}

function writeFileAtomic(file, data) {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function writeIndex(dir, index) {
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(
    indexFilePath(dir),
    `${JSON.stringify({ version: 1, lastSuccess: index.lastSuccess ?? null, backups: index.backups ?? [] }, null, 2)}\n`,
  );
}

export function writeLastSuccess(dir, record) {
  fs.mkdirSync(dir, { recursive: true });
  const line = [record.createdAt, record.file, record.sha256, String(record.size)].join('\t');
  writeFileAtomic(path.join(dir, LAST_SUCCESS_FILE), `${line}\n`);
}

// 只保留本脚本自己命名且登记为成功的最近 keep 份，其他文件一律不动。
export function applyRetention(dir, options = {}) {
  const prefix = options.prefix ?? FILE_PREFIX;
  const keep = Number(options.keep ?? DEFAULT_KEEP);
  const index = options.index ?? readIndex(dir);
  const own = index.backups
    .filter((entry) => isOwnPackageName(entry.file, prefix))
    .sort(
      (a, b) =>
        String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.file).localeCompare(String(a.file)),
    );
  const kept = own.slice(0, keep).map((entry) => entry.file);
  const deleted = [];
  const errors = [];
  for (const entry of own.slice(keep)) {
    if (entry.file === index.lastSuccess?.file) continue;
    const file = path.join(dir, entry.file);
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      deleted.push(entry.file);
    } catch (error) {
      errors.push(`${entry.file}: ${String(error.message ?? error)}`);
    }
  }
  if (deleted.length > 0 && options.persist !== false) {
    const next = { ...index, backups: index.backups.filter((entry) => !deleted.includes(entry.file)) };
    writeIndex(dir, next);
  }
  return { kept, deleted, errors };
}

/* ------------------------------------------------------------------ */
/* 备份                                                                 */
/* ------------------------------------------------------------------ */

export async function createBackup(config, deps = {}) {
  const now = config.now ?? new Date();
  const password = config.password ?? '';
  if (typeof password !== 'string' || password.length < 8) {
    throw new BackupError('CONFIG', '缺少 BACKUP_PASSWORD（至少 8 个字符，建议 16 位以上随机串）');
  }
  if (!config.backupDir) throw new BackupError('CONFIG', '缺少 BACKUP_DIR');
  const backupDir = path.resolve(config.backupDir);
  const keep = Number(config.keep ?? DEFAULT_KEEP);
  if (!Number.isInteger(keep) || keep < 1 || keep > 90) {
    throw new BackupError('CONFIG', 'BACKUP_KEEP 必须是 1-90 的整数');
  }
  const prefix = config.prefix ?? FILE_PREFIX;
  const tables = normalizeTableList(config.tables);
  const migrationsDir = config.migrationsDir;
  if (!migrationsDir || !fs.existsSync(migrationsDir)) {
    throw new BackupError('CONFIG', `找不到 migrations 目录：${migrationsDir ?? '(未设置)'}`);
  }
  fs.mkdirSync(backupDir, { recursive: true });

  const client =
    config.client ??
    resolvePgClient(
      {
        container: config.container,
        databaseUrl: config.databaseUrl,
        dockerImage: config.dockerImage,
      },
      config.env ?? process.env,
    );
  const runners = { ...createPgRunners(client), ...(deps.runners ?? {}) };

  const meta =
    parseJsonOutput(await mustQuery(runners, serverInfoSql(), '读取服务器信息'), '服务器信息') ?? {};
  const allTables =
    parseJsonOutput(await mustQuery(runners, listPublicTablesSql(), '读取表清单'), '表清单') ?? [];
  const present = tables.filter((name) => allTables.includes(name));
  const missing = tables.filter((name) => !allTables.includes(name));
  if (present.length === 0) {
    throw new BackupError(
      'NO_BUSINESS_TABLES',
      `源库 public 下没有任何要备份的业务表（${tables.join(', ')}）`,
    );
  }
  const sequences =
    parseJsonOutput(await mustQuery(runners, ownedSequencesSql(present), '读取序列'), '序列') ?? [];

  // 一次 pg_dump = 一个一致性快照（pg_dump 内部使用可重复读事务）。
  const dumpArgs = ['--data-only', '--no-owner', '--no-privileges', '--format=plain'];
  for (const name of present) dumpArgs.push('--table', `public.${name}`);
  const dump = await runners.pgDump(dumpArgs);
  if (dump.code !== 0) {
    throw new BackupError('DUMP_FAILED', `pg_dump 失败（退出码 ${dump.code}）：${firstLine(dump.stderr)}`);
  }
  const dataSql = String(dump.stdout ?? '');
  if (dataSql.trim() === '') {
    throw new BackupError('DUMP_EMPTY', 'pg_dump 没有输出任何数据');
  }
  const analysis = analyzeDataSql(dataSql);
  const migrations = collectMigrations(migrationsDir);
  const noteAssets = await collectNoteAssets(dataSql, config.env ?? process.env, deps.fetch ?? fetch);

  const bundle = {
    format: FORMAT_NAME,
    formatVersion: FORMAT_VERSION,
    createdAt: now.toISOString(),
    createdAtLocal: now.toString(),
    createdBy: 'scripts/backup.mjs',
    source: {
      label: config.label ?? null,
      transport: client.kind,
      clientLabel: client.label,
      database: meta.database ?? null,
      serverVersion: meta.serverVersion ?? null,
      pgUser: meta.user ?? null,
    },
    businessTables: tables,
    missingTables: missing,
    tables: analysis.tables.map((t) => ({ name: t.name, rows: t.rows, sha256: t.sha256 })),
    sequences: sequences.map((s) => ({
      table: s.table,
      sequence: s.sequence,
      lastValue: Number(s.lastValue ?? 0),
      isCalled: Boolean(s.isCalled),
    })),
    migrations: migrations.map((m) => ({ name: m.name, sha256: m.sha256, bytes: m.bytes, sql: m.sql })),
    data: {
      kind: 'pg_dump-plain-data-only',
      sha256: sha256(dataSql),
      bytes: Buffer.byteLength(dataSql, 'utf8'),
      sql: dataSql,
    },
    excludedTables: [...EXCLUDED_TABLES],
    noteAssets,
    integrity: {
      algorithm: 'sha256',
      encryption: 'aes-256-gcm',
      kdf: 'scrypt',
      note: '先用 AES-256-GCM 认证加密包，解密后逐项核对本清单里的 SHA256',
    },
  };

  const selfCheck = verifyBundle(bundle);
  if (!selfCheck.ok) {
    throw new BackupError('SELF_CHECK_FAILED', `内置校验失败：${selfCheck.errors.join('；')}`);
  }

  const encrypted = encryptPackage(bundle, password);
  const baseName = `${prefix}${stamp(now)}${PACKAGE_EXTENSION}`;
  let name = baseName;
  for (let i = 2; fs.existsSync(path.join(backupDir, name)); i += 1) {
    name = `${prefix}${stamp(now)}-${i}${PACKAGE_EXTENSION}`;
  }
  const finalPath = path.join(backupDir, name);
  const tmpPath = path.join(backupDir, `.${name}.${randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 });
  let packageSha;
  try {
    // 落盘后重新读回解密核对，确认不是写坏的包，才原子 rename 成成功文件。
    const reloaded = decryptPackage(fs.readFileSync(tmpPath), password);
    const recheck = verifyBundle(reloaded);
    if (!recheck.ok) {
      throw new BackupError('SELF_CHECK_FAILED', `写盘后校验失败：${recheck.errors.join('；')}`);
    }
    packageSha = sha256(fs.readFileSync(tmpPath));
    fs.renameSync(tmpPath, finalPath);
  } catch (error) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* 临时文件清理失败不影响旧的成功副本 */
    }
    throw error;
  }

  const record = {
    file: name,
    createdAt: bundle.createdAt,
    size: fs.statSync(finalPath).size,
    sha256: packageSha,
    tables: analysis.tables.map((t) => ({ name: t.name, rows: t.rows })),
    missingTables: missing,
    migrations: migrations.map((m) => m.name),
    source: bundle.source,
  };
  const index = readIndex(backupDir);
  index.backups = [record, ...index.backups.filter((entry) => entry.file !== name)];
  index.lastSuccess = record;
  writeIndex(backupDir, index);
  writeLastSuccess(backupDir, record);
  const retention = applyRetention(backupDir, { prefix, keep });

  return {
    file: finalPath,
    name,
    size: record.size,
    sha256: packageSha,
    createdAt: bundle.createdAt,
    tables: record.tables,
    missingTables: missing,
    sequences: bundle.sequences,
    migrations: record.migrations,
    retention,
    lastSuccessFile: path.join(backupDir, LAST_SUCCESS_FILE),
    warnings: selfCheck.warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 恢复：目标校验                                                       */
/* ------------------------------------------------------------------ */

export function resolveRestoreTarget(config = {}, env = process.env) {
  const container = config.container ?? env.RESTORE_CONTAINER ?? '';
  if (container) {
    if (!RESTORE_CONTAINER_PATTERN.test(container)) {
      throw new BackupError(
        'UNSAFE_TARGET',
        `RESTORE_CONTAINER 必须是隔离演练容器（形如 duo-restore-check-xxx），不接受 ${container}`,
      );
    }
    if (PROTECTED_TARGET_PATTERN.test(container)) {
      throw new BackupError('UNSAFE_TARGET', `拒绝恢复到受保护容器：${container}（当前主库/生产库）`);
    }
    return {
      kind: 'container',
      container,
      label: `容器 ${container}`,
      client: {
        kind: 'container',
        container,
        image: DEFAULT_DOCKER_IMAGE,
        env: config.env ?? env,
        label: `docker exec ${container}`,
      },
    };
  }
  const databaseUrl = config.databaseUrl ?? env.RESTORE_DATABASE_URL ?? '';
  if (!databaseUrl) {
    throw new BackupError(
      'CONFIG',
      '恢复需要显式 RESTORE_CONTAINER（duo-restore-check-*）或 RESTORE_DATABASE_URL（本地演练库）',
    );
  }
  const parts = parseDatabaseUrl(databaseUrl);
  if (!LOCAL_HOSTS.includes(parts.host.toLowerCase())) {
    throw new BackupError('UNSAFE_TARGET', `恢复目标必须是本地库，拒绝远端主机：${parts.host}`);
  }
  if (!RESTORE_DATABASE_PATTERN.test(parts.database)) {
    throw new BackupError(
      'UNSAFE_TARGET',
      `恢复目标库名必须形如 duo-restore-check-*，拒绝 ${parts.database}`,
    );
  }
  if (PROTECTED_TARGET_PATTERN.test(parts.database)) {
    throw new BackupError('UNSAFE_TARGET', `拒绝恢复到受保护库：${parts.database}`);
  }
  return {
    kind: 'url',
    parts,
    label: `${parts.host}:${parts.port}/${parts.database}`,
    client: resolvePgClient({ databaseUrl, dockerImage: config.dockerImage }, env),
  };
}

// 目标检查：只允许「空 schema」或「迁移已应用且业务表全空」两种情况。
export async function assertRestoreTargetSafe(runners, options = {}) {
  const businessTables = normalizeTableList(options.businessTables ?? BUSINESS_TABLES);
  const allTables =
    parseJsonOutput(await mustQuery(runners, listPublicTablesSql(), '读取恢复目标表清单'), '表清单') ?? [];
  const present = businessTables.filter((name) => allTables.includes(name));
  const extra = allTables.filter((name) => !businessTables.includes(name));
  const counts = present.length
    ? parseJsonOutput(await mustQuery(runners, rowCountsSql(present), '统计恢复目标行数'), '行数') ?? {}
    : {};
  const extraCounts = extra.length
    ? parseJsonOutput(await mustQuery(runners, rowCountsSql(extra), '统计恢复目标其他表行数'), '行数') ?? {}
    : {};
  const nonEmpty = [];
  for (const name of present) {
    if (Number(counts[name] ?? 0) > 0) nonEmpty.push(`${name}=${counts[name]}`);
  }
  for (const name of extra) {
    if (Number(extraCounts[name] ?? 0) > 0) nonEmpty.push(`${name}=${extraCounts[name]}`);
  }
  if (nonEmpty.length > 0) {
    throw new BackupError(
      'TARGET_NOT_EMPTY',
      `拒绝覆盖非空库（${nonEmpty.join(', ')}）。恢复只允许隔离的空业务库或迁移已应用但业务表全空的目标。`,
    );
  }
  if (present.length === 0) {
    if (extra.length > 0) {
      throw new BackupError(
        'TARGET_SCHEMA_UNKNOWN',
        `恢复目标 public 下有非本项目的表：${extra.join(', ')}；请改用全新的空库`,
      );
    }
    return { mode: 'fresh', allTables, present, counts, extra, extraCounts };
  }
  if (present.length !== businessTables.length) {
    const lacking = businessTables.filter((name) => !present.includes(name));
    throw new BackupError(
      'TARGET_SCHEMA_INCOMPLETE',
      `恢复目标缺少业务表：${lacking.join(', ')}（schema 只迁移了一半，拒绝恢复）`,
    );
  }
  return { mode: 'migrated', allTables, present, counts, extra, extraCounts };
}

export async function applyMigrations(runners, migrations, options = {}) {
  const applied = [];
  for (const migration of migrations) {
    if (!/^[A-Za-z0-9_.-]+\.sql$/.test(String(migration.name ?? ''))) {
      throw new BackupError('UNTRUSTED_MIGRATION', `迁移文件名不安全：${migration.name}`);
    }
    const result = await runners.pgApply(migration.sql);
    if (result.code !== 0) {
      throw new BackupError(
        'MIGRATION_FAILED',
        `应用迁移失败（${migration.name}）：${firstLine(result.stderr)}${options.hint ? `\n${options.hint}` : ''}`,
      );
    }
    applied.push(migration.name);
  }
  return applied;
}

/* ------------------------------------------------------------------ */
/* 恢复                                                                 */
/* ------------------------------------------------------------------ */

export async function restoreBackup(config, deps = {}) {
  const password = config.password ?? '';
  if (typeof password !== 'string' || password.length === 0) {
    throw new BackupError('CONFIG', '缺少 BACKUP_PASSWORD');
  }
  const file = path.resolve(config.file ?? '');
  if (!fs.existsSync(file)) throw new BackupError('CONFIG', `找不到备份文件：${file}`);

  // 1. 解密 + 核验全部 SHA256（GCM 认证保证包没被改过，这里再核内容字段）。
  const bundle = decryptPackage(fs.readFileSync(file), password);
  const verification = verifyBundle(bundle);
  if (!verification.ok) {
    throw new BackupError('VERIFY_FAILED', `备份清单校验失败：${verification.errors.join('；')}`);
  }

  // 2. 目标安全校验。
  const target = resolveRestoreTarget(config, config.env ?? process.env);
  const runners = { ...createPgRunners(target.client), ...(deps.runners ?? {}) };
  const businessTables = normalizeTableList(bundle.businessTables ?? BUSINESS_TABLES);
  const safety = await assertRestoreTargetSafe(runners, { businessTables });

  // 3. 空库先应用包内迁移；已迁移且全空的目标跳过（避免重复执行非幂等迁移）。
  let migrationsApplied = [];
  if (safety.mode === 'fresh') {
    migrationsApplied = await applyMigrations(runners, bundle.migrations, {
      hint: '如果目标是完整 Supabase Auth 系统请先初始化 auth schema；本地演练请先用 tests/database/bootstrap.sql 提供 roles/auth 最小 fixture。',
    });
  }

  // 4. 恢复业务数据（一次事务）。
  // Restore recorded assignments exactly; question inserts must not derive extra tags.
  const dataResult = await runners.pgApply("select set_config('app.restoring_backup','on',false);\n" + bundle.data.sql);
  if (dataResult.code !== 0) {
    throw new BackupError('DATA_RESTORE_FAILED', `恢复数据失败：${firstLine(dataResult.stderr)}`);
  }

  // 5. identity 序列对齐（数据里已有 setval，这里用清单值兜底，取较大值）。
  const fixupSql = buildSequenceFixupSql(bundle.sequences ?? []);
  if (fixupSql.trim() !== '') {
    const fixup = await runners.pgApply(fixupSql);
    if (fixup.code !== 0) {
      throw new BackupError('SEQUENCE_FIXUP_FAILED', `序列校准失败：${firstLine(fixup.stderr)}`);
    }
  }

  // 6. 恢复后核对行数（录入前后核对）。
  const restoredCounts =
    parseJsonOutput(
      await mustQuery(runners, rowCountsSql(businessTables), '统计恢复后行数'),
      '行数',
    ) ?? {};
  const expected = new Map((bundle.tables ?? []).map((t) => [t.name, Number(t.rows)]));
  const tableReport = businessTables.map((name) => {
    const restored = Number(restoredCounts[name] ?? 0);
    const expectedRows = expected.has(name) ? expected.get(name) : 0;
    return { name, expectedRows, restoredRows: restored, ok: expectedRows === restored };
  });
  const mismatched = tableReport.filter((t) => !t.ok);
  if (mismatched.length > 0) {
    throw new BackupError(
      'ROWCOUNT_MISMATCH',
      `恢复后行数与备份不符：${mismatched.map((t) => `${t.name} 期望 ${t.expectedRows} 实际 ${t.restoredRows}`).join('；')}`,
    );
  }

  const noteAssetsDir = extractNoteAssets(bundle.noteAssets, `${file}-assets`);
  return {
    file,
    noteAssetsDir,
    createdAt: bundle.createdAt,
    source: bundle.source,
    target: { kind: target.kind, label: target.label },
    mode: safety.mode,
    migrationsApplied,
    migrationsInPackage: (bundle.migrations ?? []).map((m) => m.name),
    tables: tableReport,
    sequences: bundle.sequences ?? [],
    warnings: verification.warnings,
  };
}
