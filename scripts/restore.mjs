#!/usr/bin/env node
// 恢复入口：先把加密包解密并核验全部 SHA256，再对「隔离空库」恢复。
//
// 必填：
//   BACKUP_PASSWORD
//   备份文件：--file <path> 或 BACKUP_FILE
//   目标（二选一，必须显式设置）：
//     RESTORE_CONTAINER      形如 duo-restore-check-xxx 的演练容器（docker exec 客户端）
//     RESTORE_DATABASE_URL   本地演练库，库名须形如 duo-restore-check-xxx
// 可选：
//   RESTORE_DOCKER_IMAGE     没有本机 psql 时的客户端镜像，默认 postgres:17-alpine
//
// 安全边界：
//   - 拒绝 supabase_db_*、duo-study、postgres 等主库/生产库名；
//   - 拒绝远端主机；只允许 localhost/127.0.0.1/::1/host.docker.internal；
//   - 目标业务表必须全空；迁移已应用的空库直接灌数据，全新的空 schema 先应用包内迁移；
//   - 只接受本工具产出的加密包（AES-256-GCM 认证，口令错误或包被改过直接拒绝）。
//
// 用法：node scripts/restore.mjs --file <备份文件> [--verify-only] [--json]
// 退出码：0 成功；1 恢复失败；2 配置/参数错误；3 目标不安全。

import path from 'node:path';
import { BackupError, restoreBackup } from './lib/backup.mjs';

function parseArgs(argv) {
  const args = { file: process.env.BACKUP_FILE, verifyOnly: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--file' || item === '-f') args.file = argv[(i += 1)];
    else if (item === '--verify-only') args.verifyOnly = true;
    else if (item === '--json') args.json = true;
    else if (item === '--help' || item === '-h') args.help = true;
    else if (!item.startsWith('-') && !args.file) args.file = item;
    else throw new BackupError('CONFIG', `未知参数：${item}`);
  }
  return args;
}

function line(text = '') {
  process.stdout.write(`${text}\n`);
}

function printReport(report) {
  line(`恢复成功：${report.file}`);
  line(`  备份时间：${report.createdAt}`);
  line(`  目标：${report.target.label}（模式 ${report.mode === 'fresh' ? '全新空库 → 应用包内迁移' : '迁移已应用的空库 → 直接灌数据'}）`);
  if (report.migrationsApplied.length > 0) {
    line(`  已应用迁移：${report.migrationsApplied.join(', ')}`);
  }
  line(`  表行数核对：${report.tables.map((t) => `${t.name}=${t.restoredRows}`).join(', ')}`);
  line(`  序列：${report.sequences.map((s) => `${s.sequence}=${s.lastValue}`).join(', ') || '（无）'}`);
  if (report.noteAssetsDir) line(`  答案图片已校验并提取：${report.noteAssetsDir}；使用 restore-note-assets.mjs 回传隔离 Storage。`);
  line('');
  line('后续动作（脚本不会替你做）：');
  line('  1. 用原私密链接重新进入空间，确认两个角色、题库、今日题单和日程；');
  line('  2. 匿名会话授权（space_sessions）不备份，链接会重新写入新的会话行；');
  line('  3. 确认无误后删除演练容器/演练库。');
  for (const warning of report.warnings ?? []) line(`  ! ${warning}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    line('用法：node scripts/restore.mjs --file <备份文件> [--verify-only] [--json]');
    line('环境变量：BACKUP_PASSWORD；RESTORE_CONTAINER 或 RESTORE_DATABASE_URL（见 ops/backup.md）。');
    return 0;
  }
  if (!args.file) throw new BackupError('CONFIG', '缺少备份文件：--file <path> 或 BACKUP_FILE');
  const password = process.env.BACKUP_PASSWORD ?? '';
  if (!password) throw new BackupError('CONFIG', '缺少 BACKUP_PASSWORD');

  if (args.verifyOnly) {
    const { decryptPackage, verifyBundle } = await import('./lib/backup.mjs');
    const fs = await import('node:fs');
    const bundle = decryptPackage(fs.readFileSync(path.resolve(args.file)), password);
    const result = verifyBundle(bundle);
    line(`校验 ${path.resolve(args.file)}`);
    line(`  解密：通过（AES-256-GCM 认证）`);
    line(`  备份时间：${bundle.createdAt}`);
    line(`  表：${(bundle.tables ?? []).map((t) => `${t.name}=${t.rows}`).join(', ')}`);
    line(`  迁移：${(bundle.migrations ?? []).map((m) => m.name).join(', ')}`);
    line(`  完整性：${result.ok ? '全部 SHA256 通过' : `失败 ${result.errors.join('；')}`}`);
    for (const warning of result.warnings) line(`  ! ${warning}`);
    return result.ok ? 0 : 1;
  }

  const report = await restoreBackup({
    file: args.file,
    password,
    env: process.env,
    databaseUrl: process.env.RESTORE_DATABASE_URL,
    container: process.env.RESTORE_CONTAINER,
    dockerImage: process.env.RESTORE_DOCKER_IMAGE,
  });
  if (args.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else printReport(report);
  return 0;
}

try {
  process.exit((await main()) ?? 0);
} catch (error) {
  const code = error instanceof BackupError ? error.code : 'UNEXPECTED';
  process.stderr.write(`恢复失败 [${code}]：${String(error?.message ?? error)}\n`);
  if (error instanceof BackupError && (code === 'CONFIG' || code === 'UNSAFE_TARGET')) {
    process.exit(code === 'UNSAFE_TARGET' ? 3 : 2);
  }
  process.exit(1);
}
