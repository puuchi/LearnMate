import MarkdownIt from 'markdown-it'

// 禁用原始 HTML；只允许 http(s)、mailto 和相对链接，禁用 data/javascript/file。
const renderer = new MarkdownIt({ html: false, linkify: false, breaks: true })
renderer.validateLink = url => !/^[\s\u0000-\u001f]*(?:javascript|vbscript|file|data):/i.test(url)
  && (!/^[a-z][a-z\d+.-]*:/i.test(url) || /^(?:https?|mailto):/i.test(url))
export const renderMarkdown = (text: string): string => renderer.render(text)
