// 语雀/Obsidian/剪贴板题目解析：HTML 优先（Turndown+GFM → Markdown），纯文本回退。
// 边界只认标题行、「问：」、外层编号与「第 N 题」标记；独立数字、问号、代码内文字不切题。
// 双链、附件与标签先整理再切题；没有可靠边界时保留待确认片段，不把任意首行猜成题名。
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'

export interface ParsedQuestion {
  title: string
  answer: string
  source: string
  warnings: string[]
  tags?: string[]
  /** 没有可靠边界，题名需要人工确认。 */
  pendingTitle?: boolean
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
const ASKED = /^[ \t]*(?:问|问题|提问|Q)[ \t]*[:：][ \t]*(\S.*)$/i
const EMPTY_ANSWER = /^(?:答案|参考答案|正确答案|解析|答案解析|展开答案|查看答案|收起)[:：]?$/

export const MISSING_ANSWER = '缺少答案：这道题暂时没有答案，保存、导入和加入学习都不受影响，仅作提示。'
export const PENDING_TITLE = '没有识别到可靠的题目边界：原始内容已保留为待确认片段，请填写题名、拆分或合并后再导入。'

/** 剪贴板 HTML 转 Markdown（GFM：表格、删除线、任务列表）。 */
export function htmlToMarkdown(html: string): string {
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', hr: '---' })
  service.use(gfm)
  service.remove(['script', 'style', 'noscript'])
  service.addRule('yuqueFiller', {
    filter: node => node.hasAttribute('ne-filler'),
    replacement: () => '',
  })
  service.addRule('yuqueParagraph', {
    filter: node => node.nodeName.toLowerCase() === 'ne-p',
    replacement: content => `\n\n${content}\n\n`,
  })
  service.addRule('yuqueText', {
    filter: node => node.nodeName.toLowerCase() === 'ne-text',
    replacement: (content, node) => node.getAttribute('ne-bold') === 'true' && content.trim() ? `**${content}**` : content,
  })
  // Yuque uses TD cells (including its bold header), so GFM's TH-only rule keeps raw HTML.
  // Convert every table explicitly. Expand spans into cells instead of dropping merged content.
  service.addRule('noteTable', {
    filter: 'table',
    replacement: (_content, node) => {
      const grid: string[][] = []
      const rows = Array.from((node as HTMLTableElement).rows)
      for (const [rowIndex, row] of rows.entries()) {
        const line = grid[rowIndex] ?? (grid[rowIndex] = [])
        let column = 0
        for (const cell of Array.from(row.cells)) {
          while (line[column] !== undefined) column++
          const value = service.turndown(cell.innerHTML).trim().replace(/\s*\n+\s*/g, ' ').replace(/\\\|/g, '|').replace(/\|/g, '\\|')
          const rowSpan = Math.min(Math.max(Number(cell.getAttribute('rowspan')) || 1, 1), 100)
          const colSpan = Math.min(Math.max(Number(cell.getAttribute('colspan')) || 1, 1), 100)
          for (let r = 0; r < rowSpan; r++) {
            const target = grid[rowIndex + r] ?? (grid[rowIndex + r] = [])
            for (let c = 0; c < colSpan; c++) target[column + c] = value
          }
          column += colSpan
        }
      }
      const width = Math.max(0, ...grid.map(row => row.length))
      if (!width) return ''
      const markdownRow = (row: string[]) => `| ${Array.from({ length: width }, (_unused, column) => row[column] ?? '').join(' | ')} |`
      return `\n\n${[markdownRow(grid[0]!), markdownRow(Array(width).fill('---') as string[]), ...grid.slice(1).map(markdownRow)].join('\n')}\n\n`
    },
  })
  return service
    .turndown(html)
    .replace(/^([ \t]*)([-*+])[ \t]{2,}/gm, '$1$2 ')
    .replace(/^([ \t]*)(\d+\.)[ \t]{2,}/gm, '$1$2 ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Repair only imported HTML table blocks, preserving fenced HTML/code examples verbatim. */
export function repairImportedTables(markdown: string): string {
  const lines = markdown.split('\n'), output: string[] = [], prose: string[] = []
  let fence: string | null = null
  const flush = () => {
    output.push(prose.join('\n').replace(/^[ \t]{0,3}<table\b[^]*?<\/table>/gim, html => htmlToMarkdown(html)))
    prose.length = 0
  }
  for (const line of lines) {
    const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) { output.push(line); if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null }
    else if (marker) { if (prose.length) flush(); fence = marker; output.push(line) }
    else prose.push(line)
  }
  if (prose.length) flush()
  return output.join('\n')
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

/** 标签去重（大小写与全角不敏感），保留第一次出现的写法。 */
export function uniqueTags(tags: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const tag of tags) {
    const name = tag.normalize('NFKC').replace(/^#+/, '').trim()
    const key = name.toLowerCase()
    if (!name || seen.has(key)) continue
    seen.add(key)
    result.push(name)
  }
  return result
}

/** 手工输入的标签：逗号、顿号、分号或空白分隔，可留空。 */
export function parseTagText(text: string): string[] {
  return uniqueTags(text.split(/[,，、;；\s]+/).map(tag => tag.trim()).filter(Boolean))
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

/** YAML frontmatter 的 tags（行内数组、逗号分隔或块列表）；正文去掉 frontmatter。 */
function splitFrontmatter(text: string): { tags: string[]; body: string } {
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  if (!match) return { tags: [], body: text }
  return { tags: frontmatterTags(match[1]), body: text.slice(match[0].length) }
}

function frontmatterTags(block: string): string[] {
  const lines = block.split('\n')
  const tags: string[] = []
  for (let index = 0; index < lines.length; index++) {
    const inline = /^[ \t]*tags?[ \t]*:[ \t]*(.*)$/i.exec(lines[index])
    if (!inline) continue
    const value = inline[1].trim()
    if (value) {
      const bracket = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
      tags.push(...parseTagText(bracket.replace(/^['"]|['"]$/g, '')))
      continue
    }
    for (let next = index + 1; next < lines.length; next++) {
      const item = /^[ \t]*-[ \t]*(.+)$/.exec(lines[next])
      if (!item) break
      tags.push(item[1].replace(/^['"]|['"]$/g, '').trim())
    }
  }
  return uniqueTags(tags)
}

/** `[[文件|显示]]` 取显示文字；`[[文件#标题]]` 保留可读文字。 */
function readableLink(inner: string): string {
  const separator = inner.indexOf('|')
  const alias = separator >= 0 ? inner.slice(separator + 1).trim() : ''
  return alias || inner.trim()
}

function replaceLinks(segment: string): string {
  return segment
    .replace(/!\[\[([^\]\n]+)\]\]/g, (_all, target: string) => `（附件「${target.trim()}」没有随笔记取到内容）`)
    .replace(/\[\[([^\]\n]+)\]\]/g, (_all, inner: string) => readableLink(inner))
}

/** 只在行内代码之外做替换，代码里的字面反引号内容保持原样。 */
function mapOutsideInlineCode(line: string, transform: (segment: string) => string): string {
  const pattern = /(`+)[\s\S]*?\1/g
  let result = ''
  let last = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(line))) {
    result += transform(line.slice(last, match.index)) + match[0]
    last = match.index + match[0].length
  }
  return result + transform(line.slice(last))
}

/** Obsidian 双链：去掉链接标记保留可读文字；附件给出明确提示；围栏和行内代码内保持字面内容。 */
export function readObsidianLinks(text: string): string {
  const lines = text.split('\n')
  const inFence = fenceState(lines)
  return lines.map((line, index) => (inFence[index] ? line : mapOutsideInlineCode(line, replaceLinks))).join('\n')
}

/** 显式 #标签：忽略代码、纯数字和 URL/双链里的 #。返回去掉标签后的文字和标签列表。 */
export function extractTags(text: string): { text: string; tags: string[] } {
  const pattern = /(?<=^|[^\p{L}\p{N}_#/])#([\p{L}\p{N}_/-]+)[ \t]?/gu
  const lines = text.split('\n')
  const inFence = fenceState(lines)
  const tags: string[] = []
  const cleaned = lines.map((line, index) => {
    if (inFence[index]) return line
    return mapOutsideInlineCode(line, segment => segment
      .replace(pattern, (all: string, name: string) => {
        if (/^\d+$/.test(name)) return all
        tags.push(name)
        return ''
      })
      .replace(/[ \t]+$/g, ''))
  })
  return { text: cleaned.join('\n'), tags: uniqueTags(tags) }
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

/** 没有可靠边界时保留原文，题名留空等人工确认。 */
function pending(answer: string): ParsedQuestion {
  return { title: '', answer: answer.trim(), source: '', warnings: [PENDING_TITLE], pendingTitle: true }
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
  const extra = preamble.join('\n').trim()
  if (extra) result.unshift(pending(extra))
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
    // 问答标识只在不是题号行时才当边界，避免「问：」出现在题号后面被重复判断。
    const asked = marked || numbered ? null : raw.match(ASKED)
    let isBoundary = false
    let title = ''
    let indent = 0
    let number: number | null = null

    if (marked) {
      indent = indentOf(marked[1])
      number = Number(marked[2])
      title = marked[3].trim() || `第${marked[2]}题`
      isBoundary = true
    } else if (asked) {
      indent = indentOf(line)
      title = asked[1].trim()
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
  const result = sections.map(section => finish(section.title, section.body, section.warnings))
  // 开头不属于任何题的原文不丢弃，也不猜题名：留成待确认片段。
  if (extra) result.unshift(pending(extra))
  return result
}

/** 把标签挂到题目上：frontmatter 的 tags 归这段笔记的所有题，题目里的显式 #标签归该题。 */
function applyTags(item: ParsedQuestion, noteTags: string[]): ParsedQuestion {
  const title = extractTags(item.title)
  const answer = extractTags(item.answer)
  return {
    ...item,
    title: title.text.trim(),
    answer: answer.text,
    tags: uniqueTags([...noteTags, ...title.tags, ...answer.tags]),
  }
}

/** 解析 Markdown 或纯文本（标题行、问答标识、外层编号、第 N 题）。 */
export function parseMarkdown(text: string): ParsedQuestion[] {
  const { tags: noteTags, body } = splitFrontmatter(text.replace(/\r\n?/g, '\n'))
  const lines = readObsidianLinks(body).split('\n')
  const inFence = fenceState(lines)
  const headings: number[] = []
  lines.forEach((line, index) => {
    if (!inFence[index] && HEADING.test(line)) headings.push(index)
  })
  const items = headings.length ? splitByHeadings(lines, headings, inFence) : splitByNumbering(lines, inFence)
  return items.map(item => applyTags(item, noteTags))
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

/** 合并相邻题：保留上一题标题，答案按顺序拼接，标签取并集。 */
export function mergeParsed(first: ParsedQuestion, rest: ParsedQuestion[]): ParsedQuestion {
  const parts = [first.answer, ...rest.map(item => item.answer)].filter(part => part.trim())
  return {
    title: first.title,
    answer: parts.join('\n\n'),
    source: first.source,
    tags: uniqueTags([...(first.tags ?? []), ...rest.flatMap(item => item.tags ?? [])]),
    warnings: first.warnings.filter(warning => warning !== MISSING_ANSWER),
    pendingTitle: first.pendingTitle,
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
  const tags = uniqueTags(item.tags ?? [])
  return [
    { title: item.title, answer: head, source: item.source, warnings: [], tags, pendingTitle: item.pendingTitle },
    { title, answer, source: item.source, warnings: answer.trim() ? [] : [MISSING_ANSWER], tags },
  ]
}
