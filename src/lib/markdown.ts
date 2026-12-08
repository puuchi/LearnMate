import MarkdownIt from 'markdown-it'

// 禁用原始 HTML；只允许 http(s)、mailto 和相对链接，禁用 data/javascript/file。
const renderer = new MarkdownIt({ html: false, linkify: false, breaks: true })
renderer.validateLink = url => !/^[\s\u0000-\u001f]*(?:javascript|vbscript|file|data):/i.test(url)
  && (!/^[a-z][a-z\d+.-]*:/i.test(url) || /^(?:https?|mailto):/i.test(url))
export function renderMarkdown(text: string, assets: Readonly<Record<string, string>> = {}): string {
  // Resolve private image placeholders before parsing. Unresolved placeholders never become external requests.
  const safe = text.replace(/learnmate-asset:([a-f0-9-]{36}\/[a-f0-9]{64})/g, (all: string) => {
    const url = assets[all]
    return url && /^https?:\/\//.test(url) ? url.replace(/[<>"\s]/g, char => encodeURIComponent(char)) : ''
  })
  return renderer.render(safe)
}
