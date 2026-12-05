// 备份/恢复单元测试：只测真实实现（加密、清单、保留策略、目标校验、恢复包装）。
// pg_dump/psql 用假 runner 代替（真实往返在 scripts/test-backup.mjs 用临时容器做）。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BackupError,
  BUSINESS_TABLES,
  FORMAT_VERSION,
  analyzeDataSql,
  applyRetention,
  assertRestoreTargetSafe,
  createBackup,
  decryptPackage,
  encryptPackage,
  indexFilePath,
  isOwnPackageName,
  normalizeTableList,
  readIndex,
  resolveRestoreTarget,
  restoreBackup,
  sha256,
  stamp,
  verifyBundle,
} from '../scripts/lib/backup.mjs';
import type { PgRunResult, PgRunners } from '../scripts/lib/backup.mjs';

const PASSWORD = 'test-password-1234';

const SAMPLE_DUMP = [
  '--',
  '-- PostgreSQL database dump',
  '--',
  '',
  'SET statement_timeout = 0;',
  '',
  'COPY public.spaces (id, title, key_hash) FROM stdin;',
  '11111111-1111-4111-8111-111111111111\t我们的空间\tabc123',
  '\\.',
  'COPY public.members (id, space_id, nickname, color) FROM stdin;',
  'aaaaaaaa-1111-4111-8111-111111111111\t11111111-1111-4111-8111-111111111111\t小明\t#3366ff',
  'aaaaaaaa-2222-4222-8222-222222222222\t11111111-1111-4111-8111-111111111111\t小周\t#ff6633',
  '\\.',
  "SELECT pg_catalog.setval('public.review_records_seq', 5, true);",
  '',
].join('\n');

const MIGRATIONS = {
  '20250101000000_core_schema.sql': 'create table public.spaces (id uuid primary key);\n',
  '20250101000100_core_review_functions.sql':
    'create or replace function public.space_open(p_key text) returns jsonb as $$ select 1::jsonb $$;\n',
};

let workDir: string;

function makeMigrationsDir(): string {
  const dir = path.join(workDir, 'migrations');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, sql] of Object.entries(MIGRATIONS)) {
    fs.writeFileSync(path.join(dir, name), sql, 'utf8');
  }
  return dir;
}

function ok(stdout: string): PgRunResult {
  return { code: 0, stdout, stderr: '' };
}

interface FakeOptions {
  tables?: string[];
  counts?: Record<string, number>;
  countsAfterRestore?: Record<string, number>;
  sequences?: unknown[];
  dump?: string;
  dumpCode?: number;
}

interface FakeState {
  applied: string[];
  dumps: string[][];
}

function fakeRunners(options: FakeOptions = {}): { runners: PgRunners; state: FakeState } {
  const state: FakeState = { applied: [], dumps: [] };
  const tableList = options.tables ?? ['spaces', 'members'];
  const runners: PgRunners = {
    async pgDump(args: string[]) {
      state.dumps.push(args);
      if (options.dumpCode && options.dumpCode !== 0) {
        return { code: options.dumpCode, stdout: '', stderr: 'pg_dump: error: connection failed' };
      }
      return ok(options.dump ?? SAMPLE_DUMP);
    },
    async pgQuery(sql: string) {
      if (sql.includes('current_database')) {
        return ok(JSON.stringify({ serverVersion: '17.0', database: 'app_test', user: 'postgres' }));
      }
      if (sql.includes('information_schema.tables')) {
        return ok(JSON.stringify(tableList));
      }
      if (sql.includes('pg_depend')) {
        return ok(
          JSON.stringify(
            options.sequences ?? [
              { table: 'review_records', sequence: 'review_records_seq', lastValue: 5, isCalled: true },
            ],
          ),
        );
      }
      if (sql.includes('count(*)')) {
        const zero: Record<string, number> = {};
        for (const name of tableList) zero[name] = 0;
        const afterRestore = state.applied.length > 0;
        return ok(
          JSON.stringify({
            ...zero,
            ...(afterRestore ? (options.countsAfterRestore ?? { spaces: 1, members: 2 }) : (options.counts ?? {})),
          }),
        );
      }
      throw new Error(`未预期的 SQL：${sql.slice(0, 60)}`);
    },
    async pgApply(sql: string) {
      state.applied.push(sql);
      return ok('');
    },
  };
  return { runners, state };
}

const TEST_CLIENT = {
  kind: 'local' as const,
  label: 'test',
  parts: {
    host: '127.0.0.1',
    port: '5432',
    user: 'postgres',
    password: 'secret',
    database: 'app_test',
  },
};

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-backup-test-'));
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('加密包', () => {
  const bundle = {
    format: 'duo-study-backup',
    formatVersion: FORMAT_VERSION,
    payload: '你好 duo',
  };

  it('往返可还原，且每次 salt/iv 独立', () => {
    const a = encryptPackage(bundle, PASSWORD);
    const b = encryptPackage(bundle, PASSWORD);
    expect(a.equals(b)).toBe(false);
    expect(a.subarray(0, 9).toString('ascii')).toBe('DUOBACKUP');
    expect(a[9]).toBe(FORMAT_VERSION);
    expect(decryptPackage(a, PASSWORD)).toEqual(bundle);
  });

  it('错误口令被拒绝', () => {
    const pkg = encryptPackage(bundle, PASSWORD);
    expect(() => decryptPackage(pkg, 'wrong-password-000')).toThrowError(BackupError);
    try {
      decryptPackage(pkg, 'wrong-password-000');
    } catch (error) {
      expect((error as BackupError).code).toBe('BAD_PASSWORD_OR_TAMPERED');
    }
  });

  it('密文、头部、tag 任一被篡改都会失败', () => {
    const pkg = encryptPackage(bundle, PASSWORD);
    const flipCipher = Buffer.from(pkg);
    flipCipher[Math.floor(flipCipher.length / 2)] ^= 0xff;
    expect(() => decryptPackage(flipCipher, PASSWORD)).toThrowError(/认证失败/);

    const flipSalt = Buffer.from(pkg);
    flipSalt[12] ^= 0x01;
    expect(() => decryptPackage(flipSalt, PASSWORD)).toThrowError(/认证失败/);

    const flipTag = Buffer.from(pkg);
    flipTag[flipTag.length - 1] ^= 0x01;
    expect(() => decryptPackage(flipTag, PASSWORD)).toThrowError(/认证失败/);

    const badMagic = Buffer.from(pkg);
    badMagic[0] = 0x58;
    expect(() => decryptPackage(badMagic, PASSWORD)).toThrowError(/DUOBACKUP/);

    const badVersion = Buffer.from(pkg);
    badVersion[9] = 99;
    expect(() => decryptPackage(badVersion, PASSWORD)).toThrowError(/版本/);
  });
});

describe('清单与数据解析', () => {
  it('按 COPY 块统计行数与 SHA256，并识别 setval', () => {
    const analysis = analyzeDataSql(SAMPLE_DUMP);
    expect(analysis.tables.map((t) => [t.name, t.rows])).toEqual([
      ['spaces', 1],
      ['members', 2],
    ]);
    expect(analysis.sequences).toEqual([{ sequence: 'review_records_seq', lastValue: 5, isCalled: true }]);
    expect(analysis.tables[0].sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('清单被改过（迁移正文/表 hash）会被 verifyBundle 拒绝', () => {
    const migrations = Object.entries(MIGRATIONS).map(([name, sql]) => ({
      name,
      sha256: sha256(sql),
      bytes: Buffer.byteLength(sql),
      sql,
    }));
    const analysis = analyzeDataSql(SAMPLE_DUMP);
    const bundle = {
      format: 'duo-study-backup',
      formatVersion: FORMAT_VERSION,
      createdAt: '2026-12-04T03:00:00.000Z',
      businessTables: [...BUSINESS_TABLES],
      tables: analysis.tables,
      sequences: analysis.sequences.map((s) => ({ ...s, table: 'review_records' })),
      migrations,
      data: {
        kind: 'pg_dump-plain-data-only',
        sha256: sha256(SAMPLE_DUMP),
        bytes: SAMPLE_DUMP.length,
        sql: SAMPLE_DUMP,
      },
    };
    expect(verifyBundle(bundle).ok).toBe(true);

    const tamperedData = { ...bundle, data: { ...bundle.data, sql: `${SAMPLE_DUMP}\n-- x\n` } };
    const dataResult = verifyBundle(tamperedData);
    expect(dataResult.ok).toBe(false);
    expect(dataResult.errors.join()).toContain('SHA256');

    const tamperedMigration = {
      ...bundle,
      migrations: [{ ...migrations[0], sql: '-- 恶意改写\n' }, migrations[1]],
    };
    const migrationResult = verifyBundle(tamperedMigration);
    expect(migrationResult.ok).toBe(false);
    expect(migrationResult.errors.join()).toContain(migrations[0].name);

    const tamperedRows = { ...bundle, tables: [{ ...bundle.tables[0], rows: 99 }, bundle.tables[1]] };
    expect(verifyBundle(tamperedRows).ok).toBe(false);
  });

  it('默认清单是 8 张业务表，拒绝 space_sessions', () => {
    expect(normalizeTableList()).toEqual(BUSINESS_TABLES);
    expect(BUSINESS_TABLES).toContain('import_batches');
    expect(BUSINESS_TABLES).not.toContain('space_sessions');
    expect(() => normalizeTableList('spaces,space_sessions')).toThrowError(/space_sessions/);
  });
});

describe('createBackup', () => {
  const backupDir = () => path.join(workDir, 'backups');

  function config(now: Date, overrides: Record<string, unknown> = {}) {
    return {
      client: TEST_CLIENT,
      backupDir: backupDir(),
      password: PASSWORD,
      migrationsDir: makeMigrationsDir(),
      now,
      ...overrides,
    };
  }

  it('写出加密包、索引和最近成功记录，并记录行数/序列/迁移', async () => {
    const { runners } = fakeRunners();
    const result = await createBackup(config(new Date('2026-12-04T03:00:00.000Z')), { runners });

    expect(result.name).toBe('duo-study-backup-20261204T030000Z.duobk');
    expect(fs.existsSync(result.file)).toBe(true);
    expect(result.tables).toEqual([
      { name: 'spaces', rows: 1 },
      { name: 'members', rows: 2 },
    ]);
    expect(result.sequences[0]).toMatchObject({ sequence: 'review_records_seq', lastValue: 5 });
    expect(result.migrations).toEqual(Object.keys(MIGRATIONS));

    const index = readIndex(backupDir());
    expect(index.lastSuccess?.file).toBe(result.name);
    expect(index.backups).toHaveLength(1);
    expect(index.backups[0].sha256).toBe(sha256(fs.readFileSync(result.file)));

    const lastSuccess = fs.readFileSync(path.join(backupDir(), 'duo-study-backup-last-success.txt'), 'utf8');
    expect(lastSuccess).toContain('2026-12-04T03:00:00.000Z');
    expect(lastSuccess).toContain(result.name);

    const bundle = decryptPackage(fs.readFileSync(result.file), PASSWORD);
    expect(bundle.formatVersion).toBe(FORMAT_VERSION);
    expect(bundle.excludedTables).toEqual(['space_sessions']);
    expect(bundle.migrations.map((m) => m.name)).toEqual(Object.keys(MIGRATIONS));
    expect(bundle.data.sql).toContain('COPY public.members');
    expect(bundle.tables.find((t) => t.name === 'members')?.rows).toBe(2);
  });

  it('只保留最近 7 份自己命名的包，其他文件不动', async () => {
    fs.mkdirSync(backupDir(), { recursive: true });
    fs.writeFileSync(path.join(backupDir(), 'manual-note.txt'), 'keep me');
    fs.writeFileSync(path.join(backupDir(), 'old-someone-else.duobk'), 'keep me too');

    const created: string[] = [];
    for (let day = 1; day <= 9; day += 1) {
      const { runners } = fakeRunners();
      const result = await createBackup(config(new Date(Date.UTC(2026, 11, day, 3, 0, 0)), { keep: 7 }), {
        runners,
      });
      created.push(result.name);
    }

    const files = fs.readdirSync(backupDir()).filter((name) => isOwnPackageName(name));
    expect(files).toHaveLength(7);
    expect(files).not.toContain(created[0]);
    expect(files).not.toContain(created[1]);
    expect(files).toContain(created[8]);
    expect(fs.existsSync(path.join(backupDir(), 'manual-note.txt'))).toBe(true);
    expect(fs.existsSync(path.join(backupDir(), 'old-someone-else.duobk'))).toBe(true);

    const index = readIndex(backupDir());
    expect(index.backups).toHaveLength(7);
    expect(index.lastSuccess?.file).toBe(created[8]);
  });

  it('pg_dump 失败时不覆盖成功副本、不更新最近成功时间', async () => {
    const good = await createBackup(config(new Date('2026-12-04T03:00:00.000Z')), {
      runners: fakeRunners().runners,
    });
    const before = fs.readFileSync(good.file);
    const indexBefore = fs.readFileSync(indexFilePath(backupDir()), 'utf8');

    const failing = fakeRunners({ dumpCode: 1 });
    await expect(
      createBackup(config(new Date('2026-12-05T03:00:00.000Z')), { runners: failing.runners }),
    ).rejects.toThrowError(/pg_dump 失败/);

    expect(fs.existsSync(good.file)).toBe(true);
    expect(fs.readFileSync(good.file).equals(before)).toBe(true);
    expect(fs.readFileSync(indexFilePath(backupDir()), 'utf8')).toBe(indexBefore);
    expect(fs.readdirSync(backupDir()).some((name) => name.endsWith('.tmp'))).toBe(false);
    expect(readIndex(backupDir()).lastSuccess?.file).toBe(good.name);
  });

  it('源库没有任何业务表时拒绝生成空包', async () => {
    const { runners } = fakeRunners({ tables: [] });
    await expect(
      createBackup(config(new Date('2026-12-04T03:00:00.000Z')), { runners }),
    ).rejects.toThrowError(/没有任何要备份的业务表/);
  });

  it('保留策略只删除本脚本登记过的成功包', () => {
    fs.mkdirSync(backupDir(), { recursive: true });
    const index = {
      version: 1,
      lastSuccess: null,
      backups: Array.from({ length: 9 }, (_, i) => ({
        file: `duo-study-backup-2026120${i + 1}T030000Z.duobk`,
        createdAt: `2026-12-0${i + 1}T03:00:00.000Z`,
        size: 1,
        sha256: 'x',
        tables: [],
        missingTables: [],
        migrations: [],
        source: {},
      })),
    };
    for (const entry of index.backups) fs.writeFileSync(path.join(backupDir(), entry.file), 'pkg');
    fs.writeFileSync(path.join(backupDir(), 'unrelated.txt'), 'x');
    fs.writeFileSync(path.join(backupDir(), 'duo-study-backup-broken.duobk'), 'x');

    const result = applyRetention(backupDir(), { keep: 7, index });
    expect(result.deleted).toHaveLength(2);
    expect(fs.readdirSync(backupDir()).filter((n) => isOwnPackageName(n))).toHaveLength(7);
    expect(fs.existsSync(path.join(backupDir(), 'unrelated.txt'))).toBe(true);
    expect(fs.existsSync(path.join(backupDir(), 'duo-study-backup-broken.duobk'))).toBe(true);
  });
});

describe('恢复目标校验', () => {
  it('拒绝主库容器、远端主机和非演练库名', () => {
    expect(() => resolveRestoreTarget({ container: 'supabase_db_duo-study' }, {})).toThrowError(
      /duo-restore-check/,
    );
    expect(() => resolveRestoreTarget({ container: 'duo-study-db' }, {})).toThrowError(/duo-restore-check/);
    expect(() =>
      resolveRestoreTarget({ databaseUrl: 'postgres://u:p@db.example.com:5432/duo-restore-check-1' }, {}),
    ).toThrowError(/本地/);
    expect(() =>
      resolveRestoreTarget({ databaseUrl: 'postgres://u:p@127.0.0.1:5432/duo-study' }, {}),
    ).toThrowError(/duo-restore-check/);
    expect(() =>
      resolveRestoreTarget({ databaseUrl: 'postgres://u:p@127.0.0.1:5432/postgres' }, {}),
    ).toThrowError(/duo-restore-check/);
  });

  it('接受隔离演练容器与本地演练库', () => {
    const container = resolveRestoreTarget({ container: 'duo-restore-check-20261204' }, {});
    expect(container.kind).toBe('container');
    const url = resolveRestoreTarget(
      {
        databaseUrl: 'postgres://postgres:pw@127.0.0.1:5432/duo-restore-check-1',
        dockerImage: 'postgres:17-alpine',
      },
      {},
    );
    expect(url.kind).toBe('url');
  });

  it('空库放行，非空库/半迁移库/来历不明的表拒绝', async () => {
    const fresh = fakeRunners({ tables: [] });
    expect((await assertRestoreTargetSafe(fresh.runners, {})).mode).toBe('fresh');

    const migrated = fakeRunners({ tables: [...BUSINESS_TABLES], counts: {} });
    expect((await assertRestoreTargetSafe(migrated.runners, {})).mode).toBe('migrated');

    const nonEmpty = fakeRunners({ tables: [...BUSINESS_TABLES], counts: { questions: 3 } });
    await expect(assertRestoreTargetSafe(nonEmpty.runners, {})).rejects.toThrowError(/非空/);

    const partial = fakeRunners({ tables: ['spaces', 'members'], counts: {} });
    await expect(assertRestoreTargetSafe(partial.runners, {})).rejects.toThrowError(/缺少业务表/);

    const stranger = fakeRunners({ tables: ['legacy_old'], counts: { legacy_old: 1 } });
    await expect(assertRestoreTargetSafe(stranger.runners, {})).rejects.toThrowError(/非空/);
  });
});

describe('restoreBackup', () => {
  async function makeBackup() {
    return createBackup(
      {
        client: TEST_CLIENT,
        backupDir: path.join(workDir, 'backups'),
        password: PASSWORD,
        migrationsDir: makeMigrationsDir(),
        now: new Date('2026-12-04T03:00:00.000Z'),
      },
      { runners: fakeRunners().runners },
    );
  }

  it('全新空库先应用包内迁移再灌数据，并核对行数', async () => {
    const made = await makeBackup();
    const fresh = fakeRunners({ tables: [] });
    const report = await restoreBackup(
      { file: made.file, password: PASSWORD, container: 'duo-restore-check-1' },
      { runners: fresh.runners },
    );

    expect(report.mode).toBe('fresh');
    expect(report.migrationsApplied).toEqual(Object.keys(MIGRATIONS));
    expect(fresh.state.applied).toHaveLength(Object.keys(MIGRATIONS).length + 2); // 迁移 + 数据 + 序列校准
    expect(fresh.state.applied[0]).toContain('create table public.spaces');
    expect(fresh.state.applied.at(-2)).toContain('COPY public.members');
    expect(fresh.state.applied.at(-1)).toContain('setval');
    expect(report.tables.filter((t) => t.ok)).toHaveLength(BUSINESS_TABLES.length);
    expect(report.tables.find((t) => t.name === 'members')).toMatchObject({
      expectedRows: 2,
      restoredRows: 2,
      ok: true,
    });
  });

  it('迁移已应用且业务表全空时跳过迁移，直接灌数据', async () => {
    const made = await makeBackup();
    const target = fakeRunners({ tables: [...BUSINESS_TABLES], counts: {} });
    const report = await restoreBackup(
      { file: made.file, password: PASSWORD, container: 'duo-restore-check-1' },
      { runners: target.runners },
    );
    expect(report.mode).toBe('migrated');
    expect(report.migrationsApplied).toEqual([]);
    expect(target.state.applied[0]).toContain('COPY public.spaces');
  });

  it('错误口令和篡改包都在连库之前被拒绝', async () => {
    const made = await makeBackup();
    const target = fakeRunners({ tables: [] });

    await expect(
      restoreBackup(
        { file: made.file, password: 'wrong-password-000', container: 'duo-restore-check-1' },
        { runners: target.runners },
      ),
    ).rejects.toThrowError(/认证失败/);

    const bytes = fs.readFileSync(made.file);
    bytes[bytes.length - 5] ^= 0xff;
    fs.writeFileSync(made.file, bytes);
    await expect(
      restoreBackup(
        { file: made.file, password: PASSWORD, container: 'duo-restore-check-1' },
        { runners: target.runners },
      ),
    ).rejects.toThrowError(/认证失败/);
    expect(target.state.applied).toHaveLength(0);
  });

  it('目标非空时一个字都不写', async () => {
    const made = await makeBackup();
    const target = fakeRunners({ tables: [...BUSINESS_TABLES], counts: { questions: 1 } });
    await expect(
      restoreBackup(
        { file: made.file, password: PASSWORD, container: 'duo-restore-check-1' },
        { runners: target.runners },
      ),
    ).rejects.toThrowError(/拒绝覆盖非空库/);
    expect(target.state.applied).toHaveLength(0);
  });
});

describe('文件名与时间戳', () => {
  it('只认自己的命名格式', () => {
    expect(isOwnPackageName(`duo-study-backup-${stamp(new Date('2026-12-04T03:00:00Z'))}.duobk`)).toBe(true);
    expect(isOwnPackageName('duo-study-backup-20261204T030000Z-2.duobk')).toBe(true);
    expect(isOwnPackageName('duo-study-backup-broken.duobk')).toBe(false);
    expect(isOwnPackageName('duo-study-backup-20261204T030000Z.duobk.bak')).toBe(false);
    expect(isOwnPackageName('other-20261204T030000Z.duobk')).toBe(false);
  });
});