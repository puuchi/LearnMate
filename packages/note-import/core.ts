import MarkdownIt from 'markdown-it'

export type NoteKind = 'obsidian' | 'yuque'
export interface NoteItem {
  namespace: string
  document_key: string
  item_key: string
  title: string
  answer_markdown: string
  source_url: string
  base_revision: number | null
}
export interface NoteResult {
  document_key: string; item_key: string; namespace: string
  status: 'created' | 'updated' | 'unchanged' | 'conflict' | 'duplicate' | 'stale'
  question_id: string | null; revision: number | null
}
export interface NoteReceipt { items: NoteResult[] }
export interface ConnectionConfig { url: string; anonKey: string; token: string }
export interface PendingSend { requestId: string; items: NoteItem[] }
export class NoteSendError extends Error {
  constructor(message: string, public readonly rejected: boolean) { super(message); this.name = 'NoteSendError' }
}

const md = new MarkdownIt({ html: false })
export const normalizeText = (value: string) => value.replace(/\r\n?/g, '\n').trim()
export const sourceKey = (item: Pick<NoteItem, 'namespace' | 'document_key' | 'item_key'>) =>
  JSON.stringify([item.namespace, item.document_key, item.item_key])

/** Strip wiki/app links without altering code or losing embedded-asset locations. */
export function readableAnswer(value: string): string {
  const lines = value.split('\n'); let fence: string | null = null
  return lines.map(line => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) { if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null; return line }
    if (marker) { fence = marker; return line }
    return line.split(/(`+[^\n]*?`+)/g).map((part, index) => index % 2 ? part : part
      .replace(/(?<!!)\[\[([^\]\n]+)\]\]/g, (_all, target: string) => target.split('|').at(-1)!.trim())
      .replace(/(?<!!)\[([^\]\n]+)\]\(<?app:\/\/obsidian\.md\/(?:\\.|[^\\()\n]|\((?:\\.|[^\\()\n])*\))*>?\)/g, '$1')
      .replace(/<!--[^]*?-->/g, '')).join('')
  }).join('\n').trim()
}

/** One interview note: use structural Markdown tokens so code and subheadings stay intact. */
export function extractObsidianInterview(raw: string): { title: string; answer: string } {
  const body = normalizeText(raw).replace(/^---[ \t]*\n[^]*?\n---[ \t]*(?:\n|$)/, '')
  const lines = body.split('\n'), tokens = md.parse(body, {})
  const headings = tokens.flatMap((token, index) => token.type === 'heading_open' && token.map
    ? [{ level: Number(token.tag.slice(1)), start: token.map[0], end: token.map[1], text: tokens[index + 1]?.content ?? '' }] : [])
  const titleHeading = headings.find(h => h.level === 1)
  const reference = headings.find(h => /^(?:\d+\s*[.．、)）]\s*)?面试参考答案\s*[:：]?$/.test(h.text.trim()))
  if (!titleHeading || !reference) throw new Error('未找到题目一级标题或“面试参考答案”，请检查笔记模板。')
  const end = headings.find(h => h.start > reference.start && h.level <= reference.level)?.start ?? lines.length
  const title = titleHeading.text.replace(/\s*<font\b[^>]*>\s*\d{4}\s*<\/font>\s*$/i, '').replace(/<[^>]+>/g, '').trim()
  const answer = readableAnswer(lines.slice(reference.end, end).join('\n'))
  if (!title) throw new Error('题目不能为空。')
  return { title, answer }
}

export function parseConnection(text: string): ConnectionConfig {
  const config = JSON.parse(text) as ConnectionConfig
  const url = new URL(config.url)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('连接地址须使用 HTTPS；本机开发可使用 localhost。')
  if (!config.anonKey || !/^[a-f0-9]{64}$/.test(config.token)) throw new Error('连接配置不完整，请在题库重新生成。')
  return { url: url.origin, anonKey: config.anonKey, token: config.token }
}

/** Host-independent transport. The caller persists the request BEFORE sending it. */
export async function sendNotes(config: ConnectionConfig, pending: PendingSend, fetcher: typeof fetch = fetch): Promise<NoteReceipt> {
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 30_000)
  try {
    const response = await fetcher(`${config.url}/rest/v1/rpc/note_receive`, {
      method: 'POST', headers: { apikey: config.anonKey, 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ p_token: config.token, p_request_id: pending.requestId, p_items: pending.items }),
    })
    const data: unknown = await response.json()
    if (!response.ok) throw new NoteSendError(typeof data === 'object' && data && 'message' in data ? String(data.message) : `发送失败（${response.status}）`, [400, 401, 403, 404, 413, 422].includes(response.status))
    if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items)) throw new Error('发送结果无法确认，请重试原请求。')
    const statuses = ['created', 'updated', 'unchanged', 'conflict', 'duplicate', 'stale']
    for (const item of data.items) if (!item || typeof item !== 'object' || !statuses.includes(item.status)
      || typeof item.document_key !== 'string' || typeof item.item_key !== 'string' || typeof item.namespace !== 'string'
      || !(item.revision === null || Number.isSafeInteger(item.revision))) throw new Error('发送结果无法确认，请重试原请求。')
    if (data.items.length !== pending.items.length || data.items.some((item, index) => sourceKey(item) !== sourceKey(pending.items[index]!))) throw new Error('发送回执与原请求不一致，请重试。')
    return data as NoteReceipt
  } finally { clearTimeout(timeout) }
}

export function receiptLabel(receipt: NoteReceipt): string {
  const count = (status: NoteResult['status']) => receipt.items.filter(item => item.status === status).length
  return [`新增 ${count('created')} 题`, `更新 ${count('updated')} 题`, `未变化 ${count('unchanged')} 题`,
    ...(count('conflict') ? [`${count('conflict')} 题需在学习系统选择版本`] : []),
    ...(count('duplicate') ? [`${count('duplicate')} 题同名，需在学习系统确认`] : []),
    ...(count('stale') ? [`${count('stale')} 题来源版本已变化，请在学习系统选择保留版本`] : [])].join('，')
}
