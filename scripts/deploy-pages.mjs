// Cloudflare Pages 免费部署：先检查凭据与公开配置，缺失时明确失败，不伪造上线结果。
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const token = process.env.CLOUDFLARE_API_TOKEN
const account = process.env.CLOUDFLARE_ACCOUNT_ID
const project = process.env.CLOUDFLARE_PAGES_PROJECT || 'duo-study'
const supabaseUrl = process.env.VITE_SUPABASE_URL
const anonKey = process.env.VITE_SUPABASE_ANON_KEY
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'

const missing = Object.entries({
  CLOUDFLARE_API_TOKEN: token,
  CLOUDFLARE_ACCOUNT_ID: account,
  VITE_SUPABASE_URL: supabaseUrl,
  VITE_SUPABASE_ANON_KEY: anonKey,
}).filter(([, value]) => !value).map(([name]) => name)

if (missing.length) {
  console.error(`缺少部署配置：${missing.join('、')}。`)
  console.error('请先按 ops/deploy.md 准备 Cloudflare Pages 项目与 Supabase 线上项目；未配置时不会部署。')
  process.exit(1)
}
if (/service_role|secret/i.test(anonKey) || /service_role|secret/i.test(supabaseUrl)) {
  console.error('前端只能使用公开的 anon key，不能把 service_role 或管理密钥打进构建。')
  process.exit(1)
}
if (!['http:', 'https:'].includes(new URL(supabaseUrl).protocol)) {
  console.error('VITE_SUPABASE_URL 必须是 Supabase 项目的 https 地址。')
  process.exit(1)
}

const build = spawnSync(npm, ['run', 'build'], { stdio: 'inherit', env: process.env })
if (build.status !== 0 || !existsSync('dist/index.html')) {
  console.error('构建失败，未部署。')
  process.exit(build.status ?? 1)
}

// wrangler 只在部署时通过 npx 取得；版本固定在大版本 4，避免与 Pages 接口漂移。
const deploy = spawnSync(npx, [
  '--yes', 'wrangler@4', 'pages', 'deploy', 'dist',
  '--project-name', project, '--branch', 'main', '--commit-dirty=true',
], { stdio: 'inherit', env: process.env })
process.exit(deploy.status ?? 1)