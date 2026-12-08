import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { collectNoteAssets, verifyNoteAssets } from '../scripts/lib/note-assets-backup.mjs'
const bytes = Buffer.from('sample image bytes'), digest = createHash('sha256').update(bytes).digest('hex')
const path = `cccccccc-0000-4000-8000-000000000001/${digest}`, sql = `learnmate-asset:${path}`
it('正文引用的图片随备份读取并校验，重复引用只备份一次', async () => {
  const assets = await collectNoteAssets(sql + sql, { BACKUP_STORAGE_URL: 'https://backend.test', BACKUP_STORAGE_SERVICE_KEY: 'fake' }, async () => new Response(bytes, { headers: { 'Content-Type': 'image/png' } }))
  expect(assets).toHaveLength(1)
  expect(verifyNoteAssets(sql, assets)).toEqual([])
  expect(verifyNoteAssets(sql, [{ ...assets[0]!, base64: 'eA==' }])).toContain('图片 SHA256 不符')
})
it('缺少附件访问配置时备份明确失败，不能报告完整备份', async () => {
  await expect(collectNoteAssets(sql, {})).rejects.toThrow('不会生成缺少图片')
  expect(verifyNoteAssets(sql, [])).toContain('备份缺少部分答案图片')
})
