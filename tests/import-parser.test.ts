import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { htmlToMarkdown, mergeParsed, normalizeTitle, parseMarkdown, parsePaste, repairImportedTables, splitParsed } from '../src/features/questions/parser'
import { renderMarkdown } from '../src/lib/markdown'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

describe('语雀 Lake 表格', () => {
  const table = '<table class="ne-table"><tbody><tr><td><div><ne-p><ne-text ne-bold="true">对比维度</ne-text><span ne-filler="block"><br></span></ne-p></div></td><td><ne-p><ne-text>数组</ne-text></ne-p></td><td><ne-text>链表</ne-text></td></tr><tr><td><ne-text>随机访问</ne-text></td><td><ne-text>O(1)</ne-text></td><td><ne-text>O(n)</ne-text></td></tr></tbody></table>'
  it('TD 表头与 ne-p/ne-text 转成可显示的 Markdown 表格，不保留源码', () => {
    const markdown = htmlToMarkdown(table)
    expect(markdown).toContain('| **对比维度** | 数组 | 链表 |')
    expect(markdown).toContain('| 随机访问 | O(1) | O(n) |')
    expect(markdown).not.toMatch(/<table|<ne-|ne-filler/)
    expect(renderMarkdown(markdown)).toContain('<table>')
    expect(renderMarkdown(markdown)).not.toContain('&lt;table')
  })
  it('合并单元格保留对应列的值，并转义内容中的竖线', () => {
    expect(htmlToMarkdown('<table><tr><td rowspan="2">类别</td><td>A|B</td></tr><tr><td>第二行</td></tr></table>')).toContain('| 类别 | 第二行 |')
    expect(htmlToMarkdown('<table><tr><td>A|B</td></tr></table>')).toContain('A\\|B')
  })
  it('修复旧导入表格时，不改变代码围栏中的 HTML 示例', () => {
    const code = '```html\n' + table + '\n```'
    const repaired = repairImportedTables('正文\n\n' + table + '\n\n' + code)
    expect(repaired).toContain(code)
    expect(repaired.slice(0, repaired.indexOf('```html'))).not.toContain('<table')
  })
})

describe('语雀粘贴解析', () => {
  it('HTML 标题与嵌套列表：标题切题，列表保留在答案里', () => {
    const result = parsePaste({ html: fixture('yuque-heading.html'), text: '' })
    expect(result.usedHtml).toBe(true)
    expect(result.items).toHaveLength(3)
    expect(result.items[0].title).toBe('什么是事务？')
    expect(result.items[0].answer).toContain('事务是一组操作的集合。')
    expect(result.items[0].answer).toContain('- 原子性')
    expect(result.items[0].answer).toContain('  - 要么全做')
    expect(result.items[1].title).toBe('聚簇索引和二级索引的区别')
    expect(result.items[1].answer).toContain('1. 聚簇索引的叶子节点存整行数据')
  })

  it('折叠答案不在剪贴板时明确缺答，不自动补答案', () => {
    const result = parsePaste({ html: fixture('yuque-heading.html'), text: '' })
    const missing = result.items[2]
    expect(missing.title).toContain('折叠的题')
    expect(missing.answer).toBe('')
    expect(missing.warnings.join()).toContain('缺少答案')
  })

  it('HTML 优先，纯文本作为回退', () => {
    const html = '<h2>标题题</h2><p>HTML 答案</p>'
    const result = parsePaste({ html, text: '1. 文本题\n文本答案' })
    expect(result.usedHtml).toBe(true)
    expect(result.items[0].title).toBe('标题题')
    const fallback = parsePaste({ html: '', text: '1. 文本题\n文本答案' })
    expect(fallback.usedHtml).toBe(false)
    expect(fallback.items[0].title).toBe('文本题')
  })

  it('Markdown 标题切题，围栏代码里的井号不算标题', () => {
    const markdown = [
      '## 事务隔离级别',
      '读未提交、读已提交、可重复读、串行化。',
      '```sql',
      '## 这不是标题',
      'select 1;',
      '```',
      '## 索引失效',
      '对索引列使用函数。',
    ].join('\n')
    const items = parseMarkdown(markdown)
    expect(items).toHaveLength(2)
    expect(items[0].title).toBe('事务隔离级别')
    expect(items[0].answer).toContain('## 这不是标题')
    expect(items[1].title).toBe('索引失效')
  })

  it('纯文本外层第 12 题：1～6 分点后第 13 题切成 2 题', () => {
    const items = parseMarkdown(fixture('yuque-12-13.txt'))
    expect(items).toHaveLength(2)
    expect(items[0].title).toBe('什么是事务的 ACID？')
    expect(items[0].answer.split('\n')).toHaveLength(6)
    expect(items[1].title).toBe('什么情况下索引会失效？')
    expect(items[1].answer).toContain('隐式类型转换')
  })

  it('独立数字和问号不单独切题', () => {
    const items = parseMarkdown('1. 事务是什么？\n答案：一组操作。\n2\n？\n2. 索引是什么？\n答案：加速查询的结构。')
    expect(items).toHaveLength(2)
    expect(items[0].answer).toContain('2\n？')
    expect(items[1].title).toBe('索引是什么？')
  })

  it('答案列表从 1 重新开始时不把分点当新题，下一题仍能切开', () => {
    const text = ['1. 问题', '答案', '1. 分点一', '2. 分点二', '2. 下一题'].join('\n')
    const items = parseMarkdown(text)
    expect(items).toHaveLength(2)
    expect(items[0].title).toBe('问题')
    expect(items[0].answer).toContain('2. 分点二')
    expect(items[0].warnings.join()).toContain('可能是新题')
    expect(items[1].title).toBe('下一题')
  })

  it('第 12 题下的编号答案列表整段并入上一题', () => {
    const text = ['12. 事务的隔离级别', '1. 读未提交', '2. 读已提交', '3. 可重复读'].join('\n')
    const items = parseMarkdown(text)
    expect(items).toHaveLength(1)
    expect(items[0].answer.split('\n')).toHaveLength(3)
    expect(items[0].warnings).toEqual([])
  })

  it('可疑边界标警告而不是直接拆题', () => {
    const text = ['12. 第一题', '  13. 缩进的编号看起来也像新题', '  正文'].join('\n')
    const items = parseMarkdown(text)
    expect(items).toHaveLength(1)
    expect(items[0].warnings.join()).toContain('可能是新题')
  })

  it('只有题名时给出缺答案警告', () => {
    const items = parseMarkdown('## 只有标题的题')
    expect(items).toHaveLength(1)
    expect(items[0].answer).toBe('')
    expect(items[0].warnings.join()).toContain('缺少答案')
  })

  it('空剪贴板明确提示', () => {
    const result = parsePaste({ html: '', text: '   ' })
    expect(result.items).toHaveLength(0)
    expect(result.warnings.join()).toContain('没有可导入的文字')
  })
})

describe('预览修正工具', () => {
  it('题名规范化用于去重提示', () => {
    expect(normalizeTitle('12. 什么是事务？')).toBe('什么是事务')
    expect(normalizeTitle('第 12 题 什么是事务')).toBe('什么是事务')
    expect(normalizeTitle('什么是事务。')).toBe('什么是事务')
    expect(normalizeTitle('什么是事务')).toBe(normalizeTitle('  什么是 事务？ '))
  })

  it('合并相邻题把答案拼在一起', () => {
    const merged = mergeParsed(
      { title: '第一题', answer: '答案一', source: '', warnings: [] },
      [{ title: '第二题', answer: '答案二', source: '', warnings: [] }],
    )
    expect(merged.title).toBe('第一题')
    expect(merged.answer).toBe('答案一\n\n答案二')
  })

  it('在指定位置拆分出新题，后段首行作为新题名', () => {
    const parts = splitParsed({ title: '合并题', answer: '前半答案\n第二题\n后半答案', source: '', warnings: [] }, 4)
    expect(parts).not.toBeNull()
    expect(parts?.[0].answer).toBe('前半答案')
    expect(parts?.[1].title).toBe('第二题')
    expect(parts?.[1].answer).toBe('后半答案')
  })

  it('拆分位置在首尾时拒绝', () => {
    expect(splitParsed({ title: '题', answer: '答案', source: '', warnings: [] }, 0)).toBeNull()
    expect(splitParsed({ title: '题', answer: '答案', source: '', warnings: [] }, 2)).toBeNull()
  })
})

describe('Obsidian 双链与代码保护', () => {
  it('双链去掉链接标记保留可读文字，附件给出明确提示', () => {
    const items = parseMarkdown('## 进程调度\n参见 [[进程调度|调度]] 和 [[文件#标题]] 以及 ![[截图.png]]')
    expect(items[0].answer).toContain('调度')
    expect(items[0].answer).toContain('文件#标题')
    expect(items[0].answer).not.toContain('[[')
    expect(items[0].answer).toContain('附件「截图.png」')
    expect(items[0].answer).toContain('没有随笔记取到内容')
  })

  it('围栏代码和行内代码里的双链保持字面内容', () => {
    const items = parseMarkdown('## 题一\n```md\n[[a|b]]\n```\n行内 `[[c|d]]` 结尾')
    expect(items[0].answer).toContain('[[a|b]]')
    expect(items[0].answer).toContain('`[[c|d]]`')
  })
})

describe('标签识别', () => {
  it('显式 #标签从题名和答案里识别，代码里的字面 # 不动', () => {
    const items = parseMarkdown('## 事务 #数据库\n答案 #事务\n```\n#不是标签\n```\n行内 `#代码`')
    expect(items[0].title).toBe('事务')
    expect(items[0].tags).toEqual(['数据库', '事务'])
    expect(items[0].answer).toContain('#不是标签')
    expect(items[0].answer).toContain('`#代码`')
  })

  it('frontmatter tags 应用到这段笔记的每道题', () => {
    const items = parseMarkdown('---\ntags: [数据库, 事务]\n---\n## 第一题\n内容一\n## 第二题 #额外\n内容二')
    expect(items).toHaveLength(2)
    expect(items[0].tags).toEqual(['数据库', '事务'])
    expect(items[1].tags).toEqual(['数据库', '事务', '额外'])
  })

  it('URL 锚点和纯数字不当作标签', () => {
    const items = parseMarkdown('## 题一\n见 https://example.com/a#section 与 #1024')
    expect(items[0].tags).toEqual([])
    expect(items[0].answer).toContain('https://example.com/a#section')
    expect(items[0].answer).toContain('#1024')
  })
})

describe('待确认片段与问答标识', () => {
  it('没有可靠边界时保留原文，不把首行猜成题名', () => {
    const items = parseMarkdown('什么是事务？\n一组操作的集合。')
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('')
    expect(items[0].pendingTitle).toBe(true)
    expect(items[0].answer).toContain('什么是事务？')
    expect(items[0].warnings.join()).toContain('没有识别到可靠的题目边界')
  })

  it('标题前的原文保留为待确认片段而不是丢弃', () => {
    const items = parseMarkdown('笔记开头说明\n\n## 一道题\n答案内容')
    expect(items).toHaveLength(2)
    expect(items[0].pendingTitle).toBe(true)
    expect(items[0].answer).toContain('笔记开头说明')
    expect(items[1].title).toBe('一道题')
  })

  it('问答标识可以切题', () => {
    const items = parseMarkdown('问：什么是事务？\n答：一组操作。\n问：什么是索引？\n答：加速查询。')
    expect(items.map(item => item.title)).toEqual(['什么是事务？', '什么是索引？'])
    expect(items[0].answer).toContain('一组操作')
  })
})

describe('空答案提示', () => {
  it('空答案只给内容提示，不写成阻断文案', () => {
    const items = parseMarkdown('## 只有标题')
    expect(items[0].warnings.join()).toContain('缺少答案')
    expect(items[0].warnings.join()).not.toMatch(/不能|不允许|暂不/)
  })
})
