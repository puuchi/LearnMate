// Restore extracted note images only to an explicitly configured local Supabase rehearsal.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
const directory = process.argv[2]
if (!directory || !process.env.RESTORE_STORAGE_URL || !process.env.RESTORE_STORAGE_SERVICE_KEY) throw new Error('用法：node scripts/restore-note-assets.mjs <恢复报告中的 noteAssetsDir>；配置 RESTORE_STORAGE_URL 和 RESTORE_STORAGE_SERVICE_KEY。')
const base = new URL(process.env.RESTORE_STORAGE_URL)
if (!['localhost', '127.0.0.1'].includes(base.hostname) || base.protocol !== 'http:') throw new Error('只允许恢复到本机隔离 Supabase。')
const entries = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'))
for (const entry of entries) {
  if (!/^[a-f0-9-]{36}\/[a-f0-9]{64}$/.test(entry.path) || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(entry.mime)) throw new Error('图片清单无效。')
  const bytes = fs.readFileSync(path.join(directory, entry.path))
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('图片校验失败。')
}
for (const entry of entries) {
  const response = await fetch(`${base.origin}/storage/v1/object/note-assets/${entry.path}`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESTORE_STORAGE_SERVICE_KEY}`, apikey: process.env.RESTORE_STORAGE_SERVICE_KEY, 'Content-Type': entry.mime, 'x-upsert': 'true' }, body: fs.readFileSync(path.join(directory, entry.path)), signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`图片恢复失败（${response.status}），请保留恢复目录后重试。`)
}
process.stdout.write(`已恢复 ${entries.length} 张答案图片。\n`)
