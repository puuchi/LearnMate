import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '../src/lib/markdown'

describe('答案安全呈现', () => {
  it('不执行原始 HTML 或事件', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n<img src=x onerror=alert(1)>')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;')
  })
  it.each(['javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'file:///etc/passwd', 'vbscript:msgbox(1)'])('禁用不安全协议 %s', url => {
    expect(renderMarkdown(`[link](${url})`)).not.toContain('<a ')
  })
  it('正常保留段落、分点、表格、代码和 HTTPS 链接', () => {
    const html = renderMarkdown('**答案**\n\n1. 原因一\n2. 原因二\n\n```sql\nSELECT 1;\n```\n\n| 列 | 值 |\n| --- | --- |\n| a | 1 |\n\n[参考](https://example.com)')
    for (const tag of ['<strong>', '<ol>', '<pre>', '<table>', 'href="https://example.com"']) expect(html).toContain(tag)
  })
})
