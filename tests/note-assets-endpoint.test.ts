import { afterEach, expect, it, vi } from 'vitest'
let handler: (request: Request) => Promise<Response>
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })
async function load() {
  vi.stubGlobal('Deno', { env: { get: (name: string) => name === 'SUPABASE_URL' ? 'https://backend.test' : 'fake-service' }, serve: (value: typeof handler) => { handler = value } })
  await import('../supabase/functions/note-assets/index')
}
it('先验证连接，再按空间和内容哈希保存私有图片', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return url.includes('/rpc/') ? new Response('{"space_id":"cccccccc-0000-4000-8000-000000000001"}') : new Response('{}') }))
  await load()
  const response = await handler(new Request('https://function.test', { method: 'POST', body: JSON.stringify({ token: 'a'.repeat(64), base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64') }) }))
  expect(response.status).toBe(200)
  const data = await response.json()
  expect(data.path).toMatch(/^cccccccc-0000-4000-8000-000000000001\/[a-f0-9]{64}$/)
  expect(calls[0]).toContain('note_connection_context'); expect(calls[1]).toContain('/storage/v1/object/note-assets/')
})
it('拒绝任意远程地址，不能将图片入口用于读取内网', async () => {
  const fetcher = vi.fn(async () => new Response('{"space_id":"cccccccc-0000-4000-8000-000000000001"}'))
  vi.stubGlobal('fetch', fetcher); await load()
  const response = await handler(new Request('https://function.test', { method: 'POST', body: JSON.stringify({ token: 'a'.repeat(64), remote_url: 'http://127.0.0.1/private' }) }))
  expect(response.status).toBe(400); expect(fetcher).toHaveBeenCalledTimes(1)
})
it('连接已解除时不读取或保存图片', async () => {
  const fetcher = vi.fn(async () => new Response('{}', { status: 403 }))
  vi.stubGlobal('fetch', fetcher); await load()
  expect((await handler(new Request('https://function.test', { method: 'POST', body: JSON.stringify({ token: 'a'.repeat(64), remote_url: 'https://cdn.nlark.com/image.png' }) }))).status).toBe(401)
  expect(fetcher).toHaveBeenCalledTimes(1)
})
