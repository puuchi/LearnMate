import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
const pattern = /^[a-f0-9-]{36}\/[a-f0-9]{64}$/
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export const assetPaths = sql => [...new Set([...sql.matchAll(/learnmate-asset:([a-f0-9-]{36}\/[a-f0-9]{64})/g)].map(match => match[1]))].sort()
export async function collectNoteAssets(sql, env = process.env, fetcher = fetch) {
  const paths = assetPaths(sql)
  if (!paths.length) return []
  const base = env.BACKUP_STORAGE_URL, key = env.BACKUP_STORAGE_SERVICE_KEY
  if (!base || !key) throw new Error('备份包含答案图片，请配置 BACKUP_STORAGE_URL 和 BACKUP_STORAGE_SERVICE_KEY；不会生成缺少图片的成功备份。')
  const origin = new URL(base)
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))) throw new Error('图片备份地址须使用 HTTPS 或本机地址。')
  const assets = []
  for (const item of paths) {
    const response = await fetcher(`${origin.origin}/storage/v1/object/authenticated/note-assets/${item}`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) })
    if (!response.ok || !response.body) throw new Error('读取答案图片失败，备份未完成。')
    const chunks = []; let size = 0; const reader = response.body.getReader()
    try { while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > 8388608) throw new Error('备份图片超过 8 MB。'); chunks.push(chunk.value) } }
    finally { await reader.cancel() }
    const bytes = Buffer.concat(chunks), sha256 = digest(bytes), mime = (response.headers.get('content-type') || '').split(';')[0]
    if (sha256 !== item.split('/')[1]) throw new Error('答案图片校验失败，备份未完成。')
    assets.push({ path: item, mime, sha256, base64: bytes.toString('base64') })
  }
  return assets
}
export function verifyNoteAssets(sql, assets) {
  const errors = [], expected = new Set(assetPaths(sql))
  if (!Array.isArray(assets)) return expected.size ? ['备份缺少答案图片'] : []
  for (const asset of assets) {
    if (!asset || typeof asset.path !== 'string' || !pattern.test(asset.path) || !expected.delete(asset.path)) { errors.push('图片路径无效、重复或未被正文引用'); continue }
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(asset.mime) || typeof asset.base64 !== 'string' || asset.base64.length > 11200000) { errors.push('图片类型或大小无效'); continue }
    const bytes = Buffer.from(asset.base64, 'base64')
    if (bytes.length > 8388608 || bytes.toString('base64') !== asset.base64 || digest(bytes) !== asset.sha256 || asset.sha256 !== asset.path.split('/')[1]) errors.push('图片 SHA256 不符')
  }
  if (expected.size) errors.push('备份缺少部分答案图片')
  return errors
}
export function extractNoteAssets(assets, directory) {
  if (!assets?.length) return null
  const target = path.resolve(directory)
  fs.mkdirSync(target, { recursive: true })
  for (const asset of assets) {
    if (!pattern.test(asset.path)) throw new Error('图片恢复路径无效。')
    const file = path.join(target, asset.path), bytes = Buffer.from(asset.base64, 'base64')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (fs.existsSync(file)) { if (digest(fs.readFileSync(file)) !== asset.sha256) throw new Error('图片恢复目标存在不同内容，已停止。') }
    else fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  }
  const manifest = JSON.stringify(assets.map(({ path, mime, sha256 }) => ({ path, mime, sha256 })), null, 2)
  const manifestPath = path.join(target, 'manifest.json')
  if (fs.existsSync(manifestPath)) { if (fs.readFileSync(manifestPath, 'utf8') !== manifest) throw new Error('图片恢复清单已存在且不同。') }
  else fs.writeFileSync(manifestPath, manifest, { flag: 'wx', mode: 0o600 })
  return target
}
