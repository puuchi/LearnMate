import type { ConnectionConfig } from './core'

/** Scan image syntax outside code; balanced parentheses and wiki embeds are retained. */
export async function rewriteImages(markdown: string, resolve: (target: string) => Promise<string>): Promise<string> {
  let result = '', index = 0, fence: string | null = null, inline: string | null = null
  while (index < markdown.length) {
    const atLineStart = index === 0 || markdown[index - 1] === '\n'
    const marker = atLineStart ? /^[ \t]{0,3}(`{3,}|~{3,})/.exec(markdown.slice(index)) : null
    if (marker) {
      if (!fence) fence = marker[1]!
      else if (marker[1]![0] === fence[0] && marker[1]!.length >= fence.length) fence = null
      const end = markdown.indexOf('\n', index)
      const stop = end < 0 ? markdown.length : end + 1
      result += markdown.slice(index, stop); index = stop; continue
    }
    if (!fence && markdown[index] === '`') {
      const ticks = /^`+/.exec(markdown.slice(index))![0]
      if (!inline) inline = ticks; else if (inline === ticks) inline = null
      result += ticks; index += ticks.length; continue
    }
    if (!fence && !inline && markdown.startsWith('![[', index)) {
      const end = markdown.indexOf(']]', index + 3)
      if (end < 0) throw new Error('图片嵌入标记不完整，请检查后重试。')
      const target = markdown.slice(index + 3, end).split('|')[0]!.trim()
      result += `![图片](<${await resolve(target)}>)`; index = end + 2; continue
    }
    if (!fence && !inline && markdown.startsWith('![', index)) {
      const labelEnd = markdown.indexOf('](', index + 2)
      if (labelEnd >= 0) {
        let cursor = labelEnd + 2, depth = 1, angled = false, quoted = false
        for (; cursor < markdown.length; cursor++) {
          const ch = markdown[cursor]
          if (ch === '\\') { cursor++; continue }
          if (ch === '<' && !quoted) angled = true
          if (ch === '>') angled = false
          if (ch === '"' && !angled) quoted = !quoted
          if (!angled && !quoted) { if (ch === '(') depth++; if (ch === ')' && --depth === 0) break }
        }
        if (depth !== 0) throw new Error('图片链接不完整，请检查后重试。')
        const raw = markdown.slice(labelEnd + 2, cursor).trim()
        const target = raw.startsWith('<') ? raw.slice(1, raw.indexOf('>')) : raw.replace(/\s+"[^]*"$/, '').trim().replace(/\\([()])/g, '$1')
        result += `![${markdown.slice(index + 2, labelEnd)}](<${await resolve(target)}>)`; index = cursor + 1; continue
      }
    }
    result += markdown[index++]
  }
  return result
}

export async function uploadAsset(config: ConnectionConfig, input: { bytes?: ArrayBuffer; mime?: string; remote_url?: string }): Promise<string> {
  let base64: string | undefined
  if (input.bytes) {
    const bytes = new Uint8Array(input.bytes)
    if (bytes.length > 8 * 1024 * 1024) throw new Error('单张图片超过 8 MB，请压缩后重试。')
    let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    base64 = btoa(binary)
  }
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 45_000)
  try {
    const response = await fetch(`${config.url}/functions/v1/note-assets`, {
      method: 'POST', headers: { apikey: config.anonKey, 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ token: config.token, base64, mime: input.mime, remote_url: input.remote_url }),
    })
    const data = await response.json() as { path?: string; error?: string }
    if (!response.ok || !data.path || !/^[a-f0-9-]{36}\/[a-f0-9]{64}$/.test(data.path)) throw new Error(data.error || '图片未能完整发送，题目尚未提交，请重试。')
    return `learnmate-asset:${data.path}`
  } finally { clearTimeout(timer) }
}
