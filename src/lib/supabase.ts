import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const key = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()

export const supabase = url && key ? createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
}) : null

export async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('请先配置 Supabase 公开连接信息。')
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw error
  return data as T
}

export function errorMessage(error: unknown): string {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)
  if (/DATE_CHANGED/.test(message)) return '已跨过上海午夜，请刷新后重新评价。'
  if (/CONFLICT|VERSION/.test(message)) return '数据已被修改，请刷新后再操作。'
  if (/ALREADY_COMPLETED|NOT_ELIGIBLE|NOT_IN_QUEUE/.test(message)) return '这题已完成或不在待练范围，请刷新题单。'
  if (/NOT_MEMBER|FORBIDDEN|UNAUTHORIZED|UNAUTHENTICATED/.test(message)) return '无权执行该操作，请重新打开空间链接或刷新。'
  if (/INVALID_LINK/.test(message)) return '空间链接无效。'
  if (/fetch|network|timeout/i.test(message)) return '网络未能确认保存结果。请保持当前页面，使用原请求重试。'
  return message
}

export function isUncertain(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true
  const code = 'code' in error ? String(error.code) : ''
  // SQLSTATE 表示服务端已明确拒绝，网络/网关错误则保留原请求。
  if (/^PGRST\d+$/.test(code)) return false
  return !/^[0-9A-Z]{5}$/.test(code) || /^5[34]/.test(code)
}
