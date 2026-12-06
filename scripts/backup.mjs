#!/usr/bin/env node
// 每日加密备份入口。只从环境变量读配置，不把数据库口令/备份口令写进命令行参数或日志。
//
// 必填：
//   BACKUP_DATABASE_URL  postgres://user:pass@host:5432/db（口令可省略，改用 PGPASSWORD）
//   或 PG_CONTAINER       受信任的本地容器名，用 docker exec 导出（本地 trust 认证）
//   BACKUP_DIR            加密包保存目录（独立磁盘/免费私有空间挂载点，由用户配置）
//   BACKUP_PASSWORD       备份加密口令（≥8 位，建议 16 位以上随机串）
// 可选：
//   BACKUP_KEEP           保留份数，默认 7（1-90）
//   BACKUP_TABLES         覆盖业务表清单（逗号分隔，默认 scripts/lib/backup.mjs 的 BUSINESS_TABLES）
//   BACKUP_DOCKER_IMAGE   没有本机 pg_dump 时使用的客户端镜像，默认 postgres:17-alpine
//   BACKUP_SOURCE_LABEL   写进清单的来源说明，如 "家里台式机"
//   PG_DATABASE/PG_USER/  PG_CONTAINER 模式下使用
//   PGPASSWORD
//
// 用法：node scripts/backup.mjs [--dry-run] [--json]
// 退出码：0 成功；1 失败（旧成功副本和索引都不动）；2 配置错误。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BackupError, BUSINESS_TABLES, createBackup } from './lib/backup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');

function parseArgs(argv) {
  const args = { dryRun: false, json: false };
  for (const item of argv) {
    if (item === '--dry-run') args.dryRun = true;
    else if (item === '--json') args.json = true;
    else if (item === '--help' || item === '-h') args.help = true;
    else throw new BackupError('CONFIG', `未知参数：${item}`);
  }
  return args;
}

function line(text = '') {
  process.stdout.write(`${text}\n`);
}

function printHelp() {
  line('用法：node scripts/backup.mjs [--dry-run] [--json]');
  line('');
  line('环境变量：BACKUP_DATABASE_URL/PG_CONTAINER、BACKUP_DIR、BACKUP_PASSWORD 必填；');
  line('          BACKUP_KEEP=7、BACKUP_TABLES、BACKUP_SOURCE_LABEL、BACKUP_DOCKER_IMAGE 可选。');
  line(`默认业务表：${BUSINESS_TABLES.join(', ')}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return 0;
  }
  const env = process.env;
  const config = {
    databaseUrl: env.BACKUP_DATABASE_URL,
    container: env.PG_CONTAINER,
    backupDir: env.BACKUP_DIR,
    password: env.BACKUP_PASSWORD,
    keep: env.BACKUP_KEEP,
    tables: env.BACKUP_TABLES,
    label: env.BACKUP_SOURCE_LABEL,
    dockerImage: env.BACKUP_DOCKER_IMAGE,
    migrationsDir: env.BACKUP_MIGRATIONS_DIR || MIGRATIONS_DIR,
    env,
  };
  if (args.dryRun) {
    line('dry-run：配置检查');
    line(`  源：${config.container ? `PG_CONTAINER=${config.container}` : config.databaseUrl ? 'BACKUP_DATABASE_URL 已设置' : '（缺少 BACKUP_DATABASE_URL）'}`);
    line(`  目录：${config.backupDir ? path.resolve(config.backupDir) : '（缺少 BACKUP_DIR）'}`);
    line(`  口令：${config.password ? `已设置（${config.password.length} 字符）` : '（缺少 BACKUP_PASSWORD）'}`);
    line(`  保留：${config.keep ?? 7} 份`);
    line(`  migrations：${config.migrationsDir}`);
    return 0;
  }
  const result = await createBackup(config);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  line(`备份成功：${result.file}`);
  line(`  创建时间：${result.createdAt}`);
  line(`  大小：${result.size} 字节 · 包 SHA256：${result.sha256}`);
  line(`  表：${result.tables.map((t) => `${t.name}=${t.rows}`).join(', ')}`);
  if (result.missingTables.length > 0) {
    line(`  未找到的表（已跳过）：${result.missingTables.join(', ')}`);
  }
  if (result.sequences.length > 0) {
    line(`  序列：${result.sequences.map((s) => `${s.sequence}=${s.lastValue}`).join(', ')}`);
  }
  line(`  迁移：${result.migrations.length} 个，随包加密保存`);
  line(`  保留：保存 ${result.retention.kept.length} 份，删除 ${result.retention.deleted.length} 份旧包`);
  for (const name of result.retention.deleted) line(`    - 删除 ${name}`);
  for (const warning of result.retention.errors ?? []) line(`    ! 保留策略警告：${warning}`);
  line(`  最近成功记录：${result.lastSuccessFile}`);
  for (const warning of result.warnings ?? []) line(`  ! ${warning}`);
  return 0;
}

try {
  const code = await main();
  process.exit(code ?? 0);
} catch (error) {
  const code = error instanceof BackupError ? error.code : 'UNEXPECTED';
  process.stderr.write(`备份失败 [${code}]：${String(error?.message ?? error)}\n`);
  if (error instanceof BackupError && error.code === 'CONFIG') {
    process.stderr.write('检查 BACKUP_DATABASE_URL / BACKUP_DIR / BACKUP_PASSWORD（详见 ops/backup.md）。\n');
    process.exit(2);
  }
  process.exit(1);
}