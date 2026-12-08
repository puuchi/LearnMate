import { parseConnection } from '../../packages/note-import/core'
const status = document.querySelector<HTMLElement>('#status')!, textarea = document.querySelector<HTMLTextAreaElement>('#config')!, connect = document.querySelector<HTMLButtonElement>('#connect')!
document.querySelector('#retry')!.addEventListener('click', async () => {
  try { const result = await chrome.runtime.sendMessage({ type: 'retry-notes' }) as { label?: string; error?: string }; status.textContent = result.error || result.label || '未确认发送结果，请重试。' }
  catch (cause) { status.textContent = String(cause) }
})
connect.addEventListener('click', async () => {
  try {
    const config = parseConnection(textarea.value)
    // Request the selected backend origin in the user gesture, never broad access to all sites.
    const backend = new URL(config.url)
    const granted = await chrome.permissions.request({ origins: [`${backend.protocol}//${backend.hostname}/*`] })
    if (!granted) throw new Error('未允许连接所选学习系统，请重新点击连接。')
    connect.disabled = true
    const stored = await chrome.storage.local.get('pending')
    if (stored.pending) throw new Error('请先重试上次发送，确认结果后再更换连接。')
    const response = await fetch(`${config.url}/rest/v1/rpc/note_connection_context`, { method: 'POST', headers: { apikey: config.anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: config.token }) })
    const data = await response.json() as { kind?: string }
    if (!response.ok || data.kind !== 'yuque') throw new Error('连接无效或不是语雀连接，请在学习系统重新生成。')
    await chrome.storage.local.set({ config }); textarea.value = ''; status.textContent = '已连接。打开面试题的语雀阅读页，点击“发送此题”即可。'
  } catch (cause) { status.textContent = String(cause instanceof Error ? cause.message : cause) }
  finally { connect.disabled = false }
})
void chrome.storage.local.get(['config', 'pending']).then(data => { status.textContent = data.pending ? '上次发送结果尚未确认，请重试。' : data.config ? '已有连接。可直接在语雀阅读页发送题目。' : '尚未连接。' })
