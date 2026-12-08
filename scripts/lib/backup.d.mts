// scripts/lib/backup.mjs 的类型声明，供 tests/backup.test.ts 使用（实现是纯 JS）。
// 只声明测试实际用到的导出，签名与实现保持一致。

export const FORMAT_NAME: string;
export const FORMAT_VERSION: number;
export const PACKAGE_MAGIC: Buffer;
export const PACKAGE_EXTENSION: string;
export const FILE_PREFIX: string;
export const INDEX_FILE: string;
export const LAST_SUCCESS_FILE: string;
export const DEFAULT_KEEP: number;
export const DEFAULT_DOCKER_IMAGE: string;
export const BUSINESS_TABLES: readonly string[];
export const EXCLUDED_TABLES: readonly string[];
export const RESTORE_CONTAINER_PATTERN: RegExp;
export const RESTORE_DATABASE_PATTERN: RegExp;
export const PROTECTED_TARGET_PATTERN: RegExp;
export const LOCAL_HOSTS: readonly string[];

export class BackupError extends Error {
  code: string;
  details?: unknown;
  constructor(code: string, message: string, details?: unknown);
}

export interface BundleTable {
  name: string;
  rows: number;
  sha256: string;
}

export interface BundleSequence {
  table?: string;
  sequence: string;
  lastValue: number;
  isCalled: boolean;
}

export interface BundleMigration {
  name: string;
  sha256: string;
  bytes: number;
  sql: string;
}

export interface BackupBundle {
  noteAssets?: Array<{ path: string; mime: string; sha256: string; base64: string }>;
  format: string;
  formatVersion: number;
  createdAt: string;
  createdAtLocal: string;
  createdBy: string;
  source: Record<string, unknown>;
  businessTables: string[];
  missingTables: string[];
  tables: BundleTable[];
  sequences: BundleSequence[];
  migrations: BundleMigration[];
  data: { kind: string; sha256: string; bytes: number; sql: string };
  excludedTables: string[];
  integrity: Record<string, unknown>;
}

export interface VerifyResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  tables: BundleTable[];
  migrations: BundleMigration[];
}

export interface AnalyzeResult {
  tables: BundleTable[];
  sequences: BundleSequence[];
}

export interface PgClient {
  kind: 'local' | 'docker' | 'container';
  label: string;
  parts?: {
    host: string;
    port: string;
    user: string;
    password: string;
    database: string;
    sslmode?: string;
  };
  container?: string;
  image?: string;
}

export interface PgRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface PgRunners {
  pgDump(args: string[]): Promise<PgRunResult>;
  pgQuery(sql: string): Promise<PgRunResult>;
  pgApply(sql: string): Promise<PgRunResult>;
}

export interface IndexRecord {
  file: string;
  createdAt: string;
  size: number;
  sha256: string;
  tables: Array<{ name: string; rows: number }>;
  missingTables: string[];
  migrations: string[];
  source: Record<string, unknown>;
}

export interface BackupIndex {
  version: number;
  lastSuccess: IndexRecord | null;
  backups: IndexRecord[];
}

export interface RetentionResult {
  kept: string[];
  deleted: string[];
  errors: string[];
}

export interface CreateBackupResult {
  file: string;
  name: string;
  size: number;
  sha256: string;
  createdAt: string;
  tables: Array<{ name: string; rows: number }>;
  missingTables: string[];
  sequences: BundleSequence[];
  migrations: string[];
  retention: RetentionResult;
  lastSuccessFile: string;
  warnings: string[];
}

export interface RestoreReport {
  noteAssetsDir?: string | null;
  file: string;
  createdAt: string;
  source: Record<string, unknown>;
  target: { kind: string; label: string };
  mode: 'fresh' | 'migrated';
  migrationsApplied: string[];
  migrationsInPackage: string[];
  tables: Array<{ name: string; expectedRows: number; restoredRows: number; ok: boolean }>;
  sequences: BundleSequence[];
  warnings: string[];
}

export function sha256(value: string | Buffer): string;
export function stamp(date?: Date): string;
export function packageNamePattern(prefix?: string): RegExp;
export function isOwnPackageName(name: string, prefix?: string): boolean;
export function firstLine(text: string): string;
export function normalizeTableList(input?: string | string[]): string[];
export function deriveKey(password: string, salt: Buffer): Buffer;
export function encryptPackage(bundle: unknown, password: string): Buffer;
export function decryptPackage(buffer: Buffer | Uint8Array, password: string): BackupBundle;
export function analyzeDataSql(sqlText: string): AnalyzeResult;
export function buildSequenceFixupSql(sequences: BundleSequence[]): string;
export function verifyBundle(bundle: unknown): VerifyResult;
export function collectMigrations(dir: string): BundleMigration[];
export function parseDatabaseUrl(raw: string): {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
  sslmode?: string;
};
export function rewriteDockerHost(host: string): string;
export function hasDocker(): boolean;
export function resolvePgClient(
  config?: { container?: string; databaseUrl?: string; dockerImage?: string },
  env?: NodeJS.ProcessEnv,
): PgClient;
export function buildPgInvocation(
  client: PgClient,
  program: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): { command: string; args: string[]; env: NodeJS.ProcessEnv };
export function runSpawn(
  invocation: { command: string; args: string[]; env: NodeJS.ProcessEnv },
  options?: { stdin?: string | Buffer; maxBytes?: number },
): Promise<{ code: number; stdout: Buffer; stderr: Buffer }>;
export function createPgRunners(client: PgClient): PgRunners;
export function serverInfoSql(): string;
export function listPublicTablesSql(): string;
export function ownedSequencesSql(tables: string[]): string;
export function rowCountsSql(tables: string[]): string;
export function indexFilePath(dir: string): string;
export function readIndex(dir: string): BackupIndex;
export function writeIndex(dir: string, index: BackupIndex): void;
export function writeLastSuccess(dir: string, record: IndexRecord): void;
export function applyRetention(
  dir: string,
  options?: { prefix?: string; keep?: number; index?: BackupIndex; persist?: boolean },
): RetentionResult;
export function createBackup(
  config: {
    backupDir?: string;
    password?: string;
    keep?: number | string;
    prefix?: string;
    tables?: string | string[];
    migrationsDir?: string;
    now?: Date;
    label?: string;
    container?: string;
    databaseUrl?: string;
    dockerImage?: string;
    client?: PgClient;
    env?: NodeJS.ProcessEnv;
  },
  deps?: { runners?: Partial<PgRunners> },
): Promise<CreateBackupResult>;
export function resolveRestoreTarget(
  config?: { container?: string; databaseUrl?: string; dockerImage?: string },
  env?: NodeJS.ProcessEnv,
): { kind: 'container' | 'url'; label: string; client: PgClient; container?: string };
export function assertRestoreTargetSafe(
  runners: PgRunners,
  options?: { businessTables?: string[] },
): Promise<{
  mode: 'fresh' | 'migrated';
  allTables: string[];
  present: string[];
  counts: Record<string, number>;
  extra: string[];
  extraCounts: Record<string, number>;
}>;
export function applyMigrations(
  runners: PgRunners,
  migrations: BundleMigration[],
  options?: { hint?: string },
): Promise<string[]>;
export function restoreBackup(
  config: {
    file?: string;
    password?: string;
    container?: string;
    databaseUrl?: string;
    dockerImage?: string;
    env?: NodeJS.ProcessEnv;
  },
  deps?: { runners?: Partial<PgRunners> },
): Promise<RestoreReport>;
