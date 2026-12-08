// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { extractObsidianInterview, parseConnection, readableAnswer, sendNotes } from '../packages/note-import/core'
import type { NoteItem } from '../packages/note-import/core'
import { rewriteImages } from '../packages/note-import/assets'
import { yuqueItem, yuqueQuestions } from '../integrations/yuque/extract'

describe('Obsidian 固定模板', () => {
  const source = `---\ntags: [面试]\n---\n# 操作系统里的进程是如何启动的 <font color="#ff0000">1201</font>\n## 1. 回答骨架\n不能导入骨架\n![[骨架图.png]]\n## 2. 面试参考答案\n<!-- 说明 -->\n先通过 [[fork]] 创建进程。\n### 程序加载\n通过 [execve](app://obsidian.md/execve) 加载。\n\n\`\`\`md\n## 3. 假标题\n[[代码字面量]]\n<!-- 代码注释 -->\n\`\`\`\n## 3. 我的回答\n不能导入我的回答\n## 7. 复习记录\n不能导入复习记录`
  it('只取一级标题和完整参考答案，嵌套标题与代码不截断', () => {
    const parsed = extractObsidianInterview(source)
    expect(parsed.title).toBe('操作系统里的进程是如何启动的')
    expect(parsed.answer).toContain('### 程序加载')
    expect(parsed.answer).toContain('通过 execve 加载')
    expect(parsed.answer).toContain('[[代码字面量]]')
    expect(parsed.answer).toContain('<!-- 代码注释 -->')
    expect(parsed.answer).not.toMatch(/不能导入|骨架图|<!-- 说明 -->/)
  })
  it('其他区域的变化不影响发送正文', () => {
    expect(extractObsidianInterview(source.replace('不能导入我的回答', '我的回答更新了'))).toEqual(extractObsidianInterview(source))
  })
  it('缺模板明确失败；允许完整模板中的空参考答案', () => {
    expect(() => extractObsidianInterview('# 问题\n## 我的回答\n正文')).toThrow('面试参考答案')
    expect(extractObsidianInterview('# 问题\n## 面试参考答案\n## 我的回答\n不导入').answer).toBe('')
  })
  it('行内代码里的双链保持字面内容', () => {
    expect(readableAnswer('`[[代码]]` 和 [[原名|显示名]]')).toBe('`[[代码]]` 和 显示名')
  })
  it('app 链接紧接中文时仍只保留标签，不吞掉后续正文或相邻链接', () => {
    const text = 'CPU 根据[程序计数器](app://obsidian.md/%E7%A8%8B%E5%BA%8F%E8%AE%A1%E6%95%B0%E5%99%A8)执行指令，通过[调度机制](app://obsidian.md/%E8%B0%83%E5%BA%A6%E6%9C%BA%E5%88%B6)管理资源。'
    expect(readableAnswer(text)).toBe('CPU 根据程序计数器执行指令，通过调度机制管理资源。')
  })
  it('带括号的函数链接可清理，普通外链、图片和代码保持原样', () => {
    const text = '[posix_spawn()](app://obsidian.md/posix_spawn\\(\\))启动；[fork](app://obsidian.md/fork)创建。'
    expect(readableAnswer(text)).toBe('posix_spawn()启动；fork创建。')
    expect(readableAnswer('`[代码](app://obsidian.md/code)` [文档](https://example.com) ![图](app://obsidian.md/image.png)')).toBe('`[代码](app://obsidian.md/code)` [文档](https://example.com) ![图](app://obsidian.md/image.png)')
  })
})

describe('答案图片', () => {
  it('只处理答案图片，保留代码并支持括号链接', async () => {
    const resolve = vi.fn(async (target: string) => 'https://assets.test/' + encodeURIComponent(target))
    const result = await rewriteImages('![[图片.png|300]]\n![图](https://cdn.nlark.com/a_(b).png)\n`![[代码.png]]`\n```md\n![[围栏.png]]\n```', resolve)
    expect(resolve.mock.calls.map(call => call[0])).toEqual(['图片.png', 'https://cdn.nlark.com/a_(b).png'])
    expect(result).toContain('`![[代码.png]]`')
    expect(result).toContain('![[围栏.png]]')
  })
  it('图片失败使本次发送准备失败', async () => {
    await expect(rewriteImages('![图](missing.png)', async () => { throw new Error('找不到图片') })).rejects.toThrow('找不到图片')
  })
})

describe('语雀阅读页', () => {
  function page() {
    const doc = new DOMParser().parseFromString(`<h1 id="article-title">java集合</h1><article id="content"><div class="body"><h2 id="q1">1. Java 中有哪些集合类</h2><div style="display:none"><p>Collection 与 Map。</p><ol><li>List</li><li>Set</li></ol><h3 id="detail">集合的细节</h3><p>仍然是第一题的答案。</p><img src="https://cdn.nlark.com/image.png"></div><h2 id="q2">2. HashMap 为什么扩容</h2><p>第二题答案。</p></div><footer>若有收获，就点个赞吧</footer></article><aside><a href="#q1">第一题</a><a href="#detail">小标题</a><a href="#q2">第二题</a></aside>`, 'text/html')
    Object.defineProperty(doc, 'URL', { value: 'https://www.yuque.com/user/book/doc' })
    return doc
  }
  it('折叠内容被提取，列表和更深标题不切题，末题不包含页脚', () => {
    const doc = page(), questions = yuqueQuestions(doc)
    expect(questions).toHaveLength(2)
    const first = yuqueItem(doc, questions, 0), second = yuqueItem(doc, questions, 1)
    expect(first.title).toBe('Java 中有哪些集合类')
    expect(first.answer_markdown).toContain('Collection 与 Map')
    expect(first.answer_markdown).toContain('集合的细节')
    expect(first.answer_markdown).toContain('https://cdn.nlark.com/image.png')
    expect(first.answer_markdown).not.toContain('第二题答案')
    expect(second.answer_markdown).toBe('第二题答案。')
    expect(first.item_key).toBe('q1')
  })
  it('改题名不改变来源标识，发送按钮不混入标题', () => {
    const doc = page(); doc.querySelector('#q1')!.innerHTML = '3. 改后的题目<button data-learnmate>发送此题</button>'
    const item = yuqueItem(doc, yuqueQuestions(doc), 0)
    expect(item.title).toBe('改后的题目'); expect(item.item_key).toBe('q1')
  })
  it('Lake 自动编号不混入题名，保留原题本身的数字', () => {
    const doc = page()
    doc.querySelector('#q1')!.innerHTML = '<span class="ne-list-symbol">2</span><span><ne-text>数组和链表的区别</ne-text></span>'
    expect(yuqueQuestions(doc)[0]!.title).toBe('数组和链表的区别')
    doc.querySelector('#q1')!.innerHTML = '<span>3</span><ne-text>2PC 是什么？</ne-text>'
    expect(yuqueQuestions(doc)[0]!.title).toBe('2PC 是什么？')
  })
  it('编辑器与缺少答案的读取明确失败', () => {
    const doc = page(); doc.querySelector('#content')!.setAttribute('contenteditable', 'true')
    expect(() => yuqueQuestions(doc)).toThrow('阅读页')
    doc.querySelector('#content')!.removeAttribute('contenteditable'); doc.querySelector('#q2')!.nextElementSibling!.remove()
    expect(() => yuqueItem(doc, yuqueQuestions(doc), 1)).toThrow('完整读取')
  })
})

describe('发送协议', () => {
  const config = { url: 'https://backend.test', anonKey: 'public-key', token: 'a'.repeat(64) }
  const item: NoteItem = { namespace: 'vault', document_key: 'note', item_key: 'root', title: '题', answer_markdown: '答', source_url: 'obsidian://open?vault=v&file=n', base_revision: 1 }
  it('连接配置拒绝非本机 HTTP 地址', () => {
    expect(parseConnection(JSON.stringify(config))).toEqual(config)
    expect(() => parseConnection(JSON.stringify({ ...config, url: 'http://external.test' }))).toThrow('HTTPS')
  })
  it('重试发送完全相同的请求，不产生新请求编号', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ items: [{ namespace: 'vault', document_key: 'note', item_key: 'root', status: 'updated', revision: 2, question_id: 'q' }] })))
    const pending = { requestId: 'stable-request', items: [item] }
    await sendNotes(config, pending, fetcher); await sendNotes(config, pending, fetcher)
    expect(fetcher.mock.calls[0]![0]).toEqual(fetcher.mock.calls[1]![0])
    expect(fetcher.mock.calls[0]![1]?.body).toEqual(fetcher.mock.calls[1]![1]?.body)
  })
  it('数量或来源不符的响应不能被当作发送成功', async () => {
    await expect(sendNotes(config, { requestId: 'id', items: [item] }, async () => new Response('{"items":[]}'))).rejects.toThrow('不一致')
  })
})
