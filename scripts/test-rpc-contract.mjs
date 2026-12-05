// 真实数据库返回契约测试，完全使用隔离容器；不需要云端凭据。
import { spawnSync } from 'node:child_process'
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'tests/rpc-database.test.ts'], {
  stdio: 'inherit', env: { ...process.env, RUN_DATABASE_CONTRACTS: '1' },
})
if (result.error) console.error(result.error.message)
process.exit(result.status ?? 1)
