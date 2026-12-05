// 语雀/剪贴板题目解析：HTML 优先（Turndown+GFM → Markdown），纯文本回退。
// 边界只认标题行、外层编号序列与「第 N 题」标记；独立数字、问号、代码围栏内不切题。
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'

export interface ParsedQuestion {
  title: string
  answer: string
  source: string
  warnings: string[]
}

export interface ParseResult {
  usedHtml: boolean
  items: ParsedQuestion[]
  warnings: string[]
}

const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/
const HEADING = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)[ \t]*$/
const NUMBERED = /^([ \t]*)(\d{1,3})[ \t]*[.．、)）][ \t]*(\S.*)$/
const MARKED = /^([ \t]*)第[ \t]*(\d{1,3})[ \t]*题[ \t]*[.．、:：)）]?[ \t]*(.*)$/
const EMPTY_ANSWER = /^(?:答案|参考答案|正确答案|解析|答案解析|展开答案|查看答案|收起)[:：]?$/

export const MISSING_ANSWER = '缺少答案：粘贴内容里没有这道题的答案，可仅入库，暂不能标记已学。'

/** 剪贴板 HTML 转 Markdown（GFM：表格、删除线、任务列表）。 */
export function htmlToMarkdown(html: string): string {
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', hr: '---' })
  service.use(gfm)
  service.remove(['script', 'style', 'noscript'])
  return service
    .turndown(html)
    .replace(/^([ \t]*)([-*+])[ \t]{2,}/gm, '$1$2 ')
    .replace(/^([ \t]*)(\d+\.)[ \t]{2,}/gm, '$1$2 ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 题名规范化：全角转半角、去空白、去外层编号与尾标点，用于重复提示。 */
export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKC')
    .replace(/^第\s*\d{1,3}\s*题[.．、:：]?\s*/, '')
    .replace(/^\d{1,3}\s*[.．、)）]\s*/, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[。．.,，、；;：:？?！!]+$/g, '')
    .toLowerCase()
}

function stripWrap(line: string): string {
  const bold = line.match(/^([ \t]*)(?:\*\*|__)(.*?)(?:\*\*|__)[ \t]*$/)
  if (bold) return `${bold[1]}${bold[2]}`
  const italic = line.match(/^([ \t]*)[*_](.*?)[*_][ \t]*$/)
  if (italic) return `${italic[1]}${italic[2]}`
  return line
}

function indentOf(text: string): number {
  const match = text.match(/^[ \t]*/)
  return (match ? match[0] : '').replace(/\t/g, '    ').length
}

function fenceState(lines: string[]): boolean[] {
  const state: boolean[] = []
  let open: string | null = null
  for (const line of lines) {
    const match = line.match(FENCE)
    if (open) {
      state.push(true)
      if (match && line.trim().startsWith(open)) open = null
      continue
    }
    if (match) {
      open = match[1]
      state.push(true)
      continue
    }
    state.push(false)
  }
  return state
}

function finish(title: string, body: string[], warnings: string[]): ParsedQuestion {
  let answer = body.join('\n').replace(/^(?:[ \t]*\n)+/, '').replace(/[ \t\n]+$/, '')
  if (!answer.trim()) warnings.push(MISSING_ANSWER)
  else if (EMPTY_ANSWER.test(answer.trim())) {
    answer = ''
    warnings.push(MISSING_ANSWER)
  }
  return { title: title.trim(), answer, source: '', warnings }
}

function splitByHeadings(lines: string[], headings: number[], inFence: boolean[]): ParsedQuestion[] {
  const base = Math.min(...headings.map(index => (lines[index].match(HEADING) as RegExpMatchArray)[1].length))
  const headingSet = new Set(headings)
  const result: ParsedQuestion[] = []
  const preamble: string[] = []
  let open: { title: string; body: string[]; warnings: string[] } | null = null
  for (const [index, line] of lines.entries()) {
    if (!inFence[index] && headingSet.has(index)) {
      const match = line.match(HEADING) as RegExpMatchArray
      if (match[1].length === base) {
        if (open) result.push(finish(open.title, open.body, open.warnings))
        open = { title: stripWrap(match[2]).replace(/[ \t]*#+$/, ''), body: [], warnings: [] }
        continue
      }
    }
    if (open) open.body.push(line)
    else preamble.push(line)
  }
  if (open) result.push(finish(open.title, open.body, open.warnings))
  if (preamble.join('\n').trim() && result[0]) {
    result[0].warnings.unshift('粘贴内容开头有一段文字不属于任何题，未导入。')
  }
  return result
}

function splitByNumbering(lines: string[], inFence: boolean[]): ParsedQuestion[] {
  const sections: { title: string; body: string[]; warnings: string[] }[] = []
  const preamble: string[] = []
  let current: { title: string; body: string[]; warnings: string[] } | null = null
  let outerIndent: number | null = null
  let lastOuter: number | null = null
  // 当前题内答案列表的序号：从 1 重新开始后，逐条加一都算答案内容。
  let listNumber: number | null = null

  const warn = (text: string) => {
    if (current && !current.warnings.includes(text)) current.warnings.push(text)
  }
  const ambiguous = (number: number) =>
    `第 ${number} 条编号紧跟上一题编号，可能是新题，已并入上一题；需要独立成题请拆分。`

  for (const [index, line] of lines.entries()) {
    if (inFence[index]) {
      if (current) current.body.push(line)
      else preamble.push(line)
      continue
    }
    const raw = stripWrap(line)
    const marked = raw.match(MARKED)
    const numbered = raw.match(NUMBERED)
    let isBoundary = false
    let title = ''
    let indent = 0
    let number: number | null = null

    if (marked) {
      indent = indentOf(marked[1])
      number = Number(marked[2])
      title = marked[3].trim() || `第${marked[2]}题`
      isBoundary = true
    } else if (numbered) {
      indent = indentOf(numbered[1])
      number = Number(numbered[2])
      title = numbered[3].trim()
      const followsOuter = lastOuter !== null && number === lastOuter + 1
      if (outerIndent === null) {
        isBoundary = true
      } else if (indent !== outerIndent) {
        isBoundary = indent < outerIndent
        listNumber = null
      } else if (current && number === 1) {
        // 答案里的列表重新从 1 开始：优先当列表续写，不能仅凭数字就切题。
        if (listNumber === null && current.body.some(bodyLine => bodyLine.trim())) {
          warn('第 1 条编号在上一题答案里重新开始，已按答案列表并入上一题；如其实是新题，请拆分。')
        }
        listNumber = 1
        isBoundary = false
      } else if (listNumber !== null && number === listNumber + 1) {
        listNumber = number
        isBoundary = false
      } else {
        isBoundary = followsOuter
      }
      if (!isBoundary && current && followsOuter) warn(ambiguous(number))
    }

    if (isBoundary) {
      if (current) sections.push(current)
      current = { title, body: [], warnings: [] }
      outerIndent = outerIndent === null ? indent : Math.min(outerIndent, indent)
      listNumber = null
      if (number !== null) lastOuter = number
      continue
    }
    if (current) current.body.push(line)
    else preamble.push(line)
  }
  if (current) sections.push(current)

  const extra = preamble.join('\n').trim()
  if (!sections.length) {
    if (!extra) return []
    const firstIndex = preamble.findIndex(line => line.trim())
    const title = stripWrap(preamble[firstIndex]).trim()
    return [finish(title, preamble.slice(firstIndex + 1), [])]
  }
  const result = sections.map(section => finish(section.title, section.body, section.warnings))
  if (extra) result[0].warnings.unshift('粘贴内容开头有一段文字不属于任何题，未导入。')
  return result
}

/** 解析 Markdown 或纯文本（标题行、外层编号、第 N 题）。 */
export function parseMarkdown(text: string): ParsedQuestion[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const inFence = fenceState(lines)
  const headings: number[] = []
  lines.forEach((line, index) => {
    if (!inFence[index] && HEADING.test(line)) headings.push(index)
  })
  if (headings.length) return splitByHeadings(lines, headings, inFence)
  return splitByNumbering(lines, inFence)
}

/** 标准 clipboard payload：text/html 优先，text/plain 回退。 */
export function parsePaste(input: { html?: string | null; text?: string | null }): ParseResult {
  const html = (input.html ?? '').trim()
  const text = (input.text ?? '').replace(/\r\n?/g, '\n').trim()
  const warnings: string[] = []
  if (html) {
    let markdown = ''
    try {
      markdown = htmlToMarkdown(html)
    } catch {
      warnings.push('HTML 片段无法解析，已改用纯文本。')
    }
    const items = markdown.trim() ? parseMarkdown(markdown) : []
    if (items.length) return { usedHtml: true, items, warnings }
    if (text) warnings.push('HTML 片段里没有识别到题目，已改用纯文本。')
  }
  if (text) {
    const items = parseMarkdown(text)
    if (items.length) return { usedHtml: false, items, warnings }
  }
  return { usedHtml: false, items: [], warnings: [...warnings, '剪贴板里没有可导入的文字。'] }
}

/** 合并相邻题：保留上一题标题，答案按顺序拼接。 */
export function mergeParsed(first: ParsedQuestion, rest: ParsedQuestion[]): ParsedQuestion {
  const parts = [first.answer, ...rest.map(item => item.answer)].filter(part => part.trim())
  return {
    title: first.title,
    answer: parts.join('\n\n'),
    source: first.source,
    warnings: first.warnings.filter(warning => warning !== MISSING_ANSWER),
  }
}

/** 在答案的指定位置拆分：前段留在原题，后段首行作为新题标题。 */
export function splitParsed(item: ParsedQuestion, offset: number): [ParsedQuestion, ParsedQuestion] | null {
  const cut = Math.max(0, Math.min(offset, item.answer.length))
  const head = item.answer.slice(0, cut).replace(/[ \t\n]+$/, '')
  const tail = item.answer.slice(cut).replace(/^(?:[ \t]*\n)+/, '')
  if (!head.trim() || !tail.trim()) return null
  const tailLines = tail.split('\n')
  const title = stripWrap(tailLines[0]).replace(/^[\s>*#-]+/, '').trim() || '（未命名题目）'
  const answer = tailLines.slice(1).join('\n').replace(/^(?:[ \t]*\n)+/, '')
  return [
    { title: item.title, answer: head, source: item.source, warnings: [] },
    { title, answer, source: item.source, warnings: answer.trim() ? [] : [MISSING_ANSWER] },
  ]
}