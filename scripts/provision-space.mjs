import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

try {
  const url = process.env.SUPABASE_URL
  const adminKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !adminKey) throw new Error('需要 SUPABASE_URL 与维护环境的 SUPABASE_SERVICE_ROLE_KEY。')
  const host = new URL(url).hostname
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host) && !process.argv.includes('--allow-remote')) throw new Error('远程初始化需显式 --allow-remote。')
  const client = createClient(url, adminKey, { auth: { persistSession: false, autoRefreshToken: false } })
  let id = process.env.SPACE_ID
  if (!id) {
    const { data, error } = await client.from('spaces').select('id').is('invite_hash', null)
    if (error) throw error
    if (data.length > 1) throw new Error('多个待初始化空间，请指定 SPACE_ID。')
    id = data[0]?.id || randomUUID()
  }
  const secret = process.env.SPACE_KEY || randomBytes(32).toString('base64url')
  if (secret.length < 32 || secret.length > 200) throw new Error('空间密钥须为 32～200 字符。')
  if (process.argv.includes('--rotate')) {
    if (!process.env.SPACE_ID) throw new Error('轮换须明确指定 SPACE_ID。')
    const { error } = await client.rpc('admin_rotate_space', { p_space: id, p_key: secret })
    if (error) throw error
  }
  const names = JSON.parse(process.env.SPACE_MEMBERS_JSON || '["小玲","小陈"]')
  if (!Array.isArray(names) || !names.length || names.some(name => typeof name !== 'string' || !name.trim())) throw new Error('SPACE_MEMBERS_JSON 须为非空成员姓名数组。')
  const { data, error } = await client.rpc('admin_create_space', { p_id: id, p_key: secret, p_title: process.env.SPACE_TITLE || '双人学习', p_names: names })
  if (error) throw error
  const link = new URL(process.env.FRONTEND_URL || 'http://127.0.0.1:5173')
  link.hash = new URLSearchParams({ space: secret }).toString()
  const result = { id: data.id, url: link.href, members: data.members }
  // 链接是访问凭据，只私下交给空间使用者，不提交、不写入构建配置。
  console.log(process.argv.includes('--json') ? JSON.stringify(result) : `空间链接（请私下保存）：${result.url}`)
} catch (error) { console.error(error.message); process.exitCode = 1 }
