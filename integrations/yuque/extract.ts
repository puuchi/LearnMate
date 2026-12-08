import { htmlToMarkdown } from '../../src/features/questions/parser'
import type { NoteItem } from '../../packages/note-import/core'

export interface YuqueQuestion { key: string; title: string; heading: Element }
const headingSelector = 'h1,h2,h3,h4,h5,h6,ne-h1,ne-h2,ne-h3,ne-h4,ne-h5,ne-h6,[data-type="heading"]'
export function readingArticle(doc: Document): Element {
  if (/\/(?:edit|editor|draft)(?:\/|$)/.test(new URL(doc.URL).pathname) || !doc.querySelector('#article-title')) throw new Error('请先完成语雀的发布／更新，再在正常阅读页发送。')
  const article = doc.querySelector('#content')
  if (!article) throw new Error('未找到完整阅读正文，请刷新语雀页面后重试。')
  if (article.matches('[contenteditable="true"]') || article.querySelector('[contenteditable="true"]')) throw new Error('请先完成发布／更新，再返回阅读页发送。')
  return article
}
export function yuqueQuestions(doc: Document): YuqueQuestion[] {
  const article = readingArticle(doc)
  const linked = new Set([...doc.querySelectorAll<HTMLAnchorElement>('a[href*="#"]')].flatMap(anchor => {
    const url = new URL(anchor.href, doc.URL)
    return url.pathname === new URL(doc.URL).pathname && url.hash ? [decodeURIComponent(url.hash.slice(1))] : []
  }))
  const candidates = [...article.querySelectorAll(headingSelector)].filter(el => !el.closest('[data-learnmate]'))
  // Prefer actual outline anchors. Without an outline, use the outermost heading level.
  const level = (el: Element) => Number(/h([1-6])/i.exec(el.tagName)?.[1] ?? el.getAttribute('data-level') ?? 2)
  const eligible = candidates.filter(el => !linked.size || linked.has(el.id) || [...el.querySelectorAll('[id]')].some(child => linked.has(child.id)))
  const minLevel = Math.min(...eligible.map(level))
  return eligible.filter(el => level(el) === minLevel)
    .map(heading => {
      const clone = heading.cloneNode(true) as Element
      clone.querySelectorAll('[data-learnmate],button,svg').forEach(el => el.remove())
      // Lake keeps generated numbering outside its authored ne-text nodes; punctuation can be CSS-only.
      const authored = [...clone.querySelectorAll('ne-text')].map(node => node.textContent ?? '').join('')
      const title = (authored || clone.textContent || '').replace(/^\s*\d+\s*[.．、)）]\s*/, '').trim()
      const key = linked.has(heading.id) ? heading.id : [...heading.querySelectorAll('[id]')].find(child => linked.has(child.id))?.id || heading.id
      if (!key || !title) throw new Error('题目缺少稳定标题标识，请刷新后重试；暂不按题号猜测身份。')
      return { key, title, heading }
    })
}

export function yuqueItem(doc: Document, questions: YuqueQuestion[], index: number): NoteItem {
  const article = readingArticle(doc), question = questions[index]
  if (!question) throw new Error('未找到所选题目。')
  let container = question.heading.parentElement ?? article
  while (container !== article && !questions.every(item => container.contains(item.heading))) container = container.parentElement ?? article
  const holder = doc.createElement('div'), next = questions[index + 1]?.heading
  let inside = false, finished = false
  // Clone the interval structurally. Hidden folded children remain present; no selection or scrolling needed.
  function clone(node: Node): Node | null {
    if (node === question!.heading) { inside = true; return null }
    if (node === next) { finished = true; return null }
    if (finished) return null
    if (node.nodeType !== 1) return inside ? node.cloneNode(true) : null
    const copy = node.cloneNode(false)
    for (const child of node.childNodes) { const part = clone(child); if (part) copy.appendChild(part) }
    return copy.hasChildNodes() || inside && ['IMG', 'BR', 'HR', 'INPUT'].includes(node.nodeName) ? copy : null
  }
  for (const node of container.childNodes) { const copy = clone(node); if (copy) holder.append(copy) }
  holder.querySelectorAll('[data-learnmate],script,style,noscript').forEach(el => el.remove())
  holder.querySelectorAll('img').forEach(image => {
    const source = image.getAttribute('data-src') || image.getAttribute('src')
    if (!source) throw new Error('有图片尚未完整加载，请等待加载完成后重试。')
    image.setAttribute('src', new URL(source, doc.URL).href)
  })
  const answer = htmlToMarkdown(holder.innerHTML)
  if (!answer.trim()) throw new Error(`“${question.title}”的答案尚未完整读取。请展开该题答案后再发送。`)
  const url = new URL(doc.URL); url.hash = ''; url.search = ''
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length !== 3) throw new Error('请在具体的语雀文档阅读页发送。')
  return { namespace: parts.slice(0, 2).join('/'), document_key: parts[2]!, item_key: question.key,
    title: question.title, answer_markdown: answer, source_url: `${url.href}#${encodeURIComponent(question.key)}`, base_revision: null }
}
