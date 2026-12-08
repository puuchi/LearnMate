// Private image ingestion for note connectors. No user token or remote cookies are logged.
export {}
declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): void }
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'apikey,content-type,authorization', 'Access-Control-Allow-Methods': 'POST,OPTIONS', 'Content-Type': 'application/json' }
const limit = 8 * 1024 * 1024
const allowed = new Set(['cdn.nlark.com', 'cdn-pri.nlark.com', 'cdn.yuque.com'])
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers })
function safeRemote(value: string): URL {
  const url = new URL(value)
  if (url.protocol !== 'https:' || !allowed.has(url.hostname) || url.username || url.password || (url.port && url.port !== '443')) throw new Error('仅支持语雀图片地址；其他外部图片请先保存到笔记附件。')
  return url
}
async function readLimited(response: Response): Promise<Uint8Array> {
  if (!response.ok || !response.body) throw new Error('图片读取失败，请确认原笔记图片可访问后重试。')
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0
  try {
    while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > limit) throw new Error('单张图片超过 8 MB。'); chunks.push(part.value) }
  } finally { await reader.cancel() }
  const data = new Uint8Array(size); let offset = 0
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length }
  return data
}
function imageType(bytes: Uint8Array): string {
  const prefix = Array.from(bytes.slice(0, 12), n => String.fromCharCode(n)).join('')
  if (bytes[0] === 0x89 && prefix.slice(1, 4) === 'PNG') return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (/^GIF8[79]a/.test(prefix)) return 'image/gif'
  if (prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP') return 'image/webp'
  throw new Error('图片格式不支持，请使用 PNG、JPEG、GIF 或 WebP。')
}
Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { headers })
  if (request.method !== 'POST') return reply(405, { error: '只接受图片发送请求。' })
  if (Number(request.headers.get('content-length') || 0) > 12_000_000) return reply(413, { error: '图片过大。' })
  try {
    const input = await request.json() as { token?: string; base64?: string; remote_url?: string }
    if (typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token)) return reply(401, { error: '连接无效，请重新连接。' })
    const base = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const auth = { apikey: key, Authorization: `Bearer ${key}` }
    const verified = await fetch(`${base}/rest/v1/rpc/note_connection_context`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: input.token }) })
    if (!verified.ok) return reply(401, { error: '连接已失效，请重新连接。' })
    const context = await verified.json() as { space_id: string }
    let bytes: Uint8Array
    if (input.remote_url) {
      let url = safeRemote(input.remote_url), response: Response | null = null
      for (let i = 0; i < 4; i++) {
        response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
        if (![301, 302, 303, 307, 308].includes(response.status)) break
        const location = response.headers.get('location'); await response.body?.cancel()
        if (!location || i === 3) throw new Error('图片重定向失败。')
        url = safeRemote(new URL(location, url).href)
      }
      bytes = await readLimited(response!)
    } else {
      if (typeof input.base64 !== 'string' || input.base64.length > 11_200_000) throw new Error('图片数据无效或超过 8 MB。')
      bytes = Uint8Array.from(atob(input.base64), char => char.charCodeAt(0))
    }
    if (!bytes.length || bytes.length > limit) throw new Error('图片为空或超过 8 MB。')
    const buffer = Uint8Array.from(bytes).buffer
    const mime = imageType(bytes), digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
    const path = `${context.space_id}/${Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')}`
    const stored = await fetch(`${base}/storage/v1/object/note-assets/${path}`, { method: 'POST', headers: { ...auth, 'Content-Type': mime, 'x-upsert': 'true' }, body: buffer })
    if (!stored.ok) return reply(502, { error: '图片保存失败，题目尚未提交。请稍后重试。' })
    return reply(200, { path })
  } catch (cause) { return reply(400, { error: cause instanceof Error ? cause.message : '图片发送失败，请重试。' }) }
})
