import { NoteSendError, parseConnection, receiptLabel, sendNotes, sourceKey } from '../../packages/note-import/core'
import type { ConnectionConfig, NoteItem, PendingSend } from '../../packages/note-import/core'
import { rewriteImages, uploadAsset } from '../../packages/note-import/assets'
let sending = false
async function deliver(config: ConnectionConfig, pending: PendingSend) {
  let receipt
  try { receipt = await sendNotes(config, pending) }
  catch (cause) { if (cause instanceof NoteSendError && cause.rejected) await chrome.storage.local.set({ pending: null }); throw cause }
  const data = await chrome.storage.local.get('revisions'), revisions = (data.revisions ?? {}) as Record<string, number>
  for (const item of receipt.items) if (item.revision !== null && ['created', 'updated', 'unchanged'].includes(item.status)) revisions[sourceKey(item)] = item.revision
  await chrome.storage.local.set({ revisions, pending: null })
  return receiptLabel(receipt)
}
chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (!message || typeof message !== 'object' || !('type' in message)) return
  const msg = message as { type: string; items?: NoteItem[] }
  if (!['send-notes', 'retry-notes'].includes(msg.type)) return
  if (sender.tab && (!sender.tab.url || new URL(sender.tab.url).origin !== 'https://www.yuque.com')) return
  if (!sender.tab && sender.url !== chrome.runtime.getURL('options.html')) return
  if (sending) { respond({ error: '正在发送，请稍候。' }); return }
  sending = true
  void (async () => {
    try {
      const data = await chrome.storage.local.get(['config', 'pending', 'revisions'])
      if (!data.config) throw new Error('请先点击浏览器工具栏中的扩展图标，连接学习系统。')
      const config = parseConnection(JSON.stringify(data.config))
      let pending = data.pending as PendingSend | null
      if (pending) return { label: '已重试上次发送。' + await deliver(config, pending) + ' 如需发送本次修改，请再点一次。' }
      if (msg.type === 'retry-notes') return { label: '没有待重试的发送。' }
      if (!msg.items?.length || msg.items.length > 500) throw new Error('请选择 1～500 道题。')
      const items: NoteItem[] = []
      for (const input of msg.items) {
        const item = { ...input }
        item.answer_markdown = await rewriteImages(item.answer_markdown, async target => target.startsWith('learnmate-asset:') ? target : uploadAsset(config, { remote_url: target }))
        item.base_revision = (data.revisions as Record<string, number> | undefined)?.[sourceKey(item)] ?? null
        items.push(item)
      }
      pending = { requestId: crypto.randomUUID(), items }
      await chrome.storage.local.set({ pending })
      return { label: await deliver(config, pending) }
    } catch (cause) { return { error: String(cause instanceof Error ? cause.message : cause) } }
    finally { sending = false }
  })().then(respond)
  return true
})
