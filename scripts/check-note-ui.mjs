import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { writeFile, unlink, mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
const root = process.cwd(), fixture = path.join(root, 'artifacts/note-ui-fixture.html')
await mkdir(path.dirname(fixture), { recursive: true })
const space = { id: 'cccccccc-0000-4000-8000-000000000001', title: '学习空间', members: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', space_id: 'cccccccc-0000-4000-8000-000000000001', nickname: '小玲', color: '#30695d' }] }
await writeFile(fixture, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="app" style="height:100dvh"></div><script type="module">import{createApp}from'vue';import Page from'/src/features/questions/QuestionLibrary.vue';import'/src/style.css';createApp(Page,{space:${JSON.stringify(space)},role:${JSON.stringify(space.members[0])},active:true}).mount('#app')</script></html>`)
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5175', '--strictPort'], { cwd: root, windowsHide: true, env: { ...process.env, VITE_SUPABASE_URL: 'https://backend.test', VITE_SUPABASE_ANON_KEY: 'fake-public' }, stdio: 'pipe' })
let browser, extension, profile
try {
  for (let attempt = 0; attempt < 60; attempt++) {
    try { if ((await fetch('http://127.0.0.1:5175/artifacts/note-ui-fixture.html')).ok) break } catch {}
    if (attempt === 59) throw new Error('UI fixture server did not start')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true })
  for (const [name, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } }), writes = []; let pending = true
    await page.route('https://backend.test/**', async route => {
      if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST,OPTIONS' } }); return }
      const operation = new URL(route.request().url()).pathname.split('/').at(-1)
      let data = []
      if (operation === 'space_library') data = [{ id: 'tagged-question', space_id: space.id, title: '消息队列如何保证消息不丢失？', answer_markdown: '可靠投递与消费确认。', source: null, version: 1, uploaded_by: [space.members[0].id], tags: ['消息可靠性'], tag_details: [{ name: '消息可靠性', origin: 'auto', reason: '题目匹配：消息可靠性', score: 100 }], learning_states: [{ role_id: space.members[0].id, stage: 1, reinforcement: false, due_date: '2026-12-08', version: 0 }] }]
      if (operation === 'space_question_order') data = { ids: [], version: 0 }
      if (operation === 'space_note_connections') data = [{ id: 'c', member_id: space.members[0].id, label: '我的笔记', kind: 'obsidian', revoked: false }]
      if (operation === 'space_note_conflicts' && pending) data = [{ id: 'f', question_id: 'q', question_version: 2, title: '数据库为什么需要索引？', answer: '系统中补充后的答案。', incoming_title: '数据库为什么需要索引？', incoming_answer: '原笔记中更新后的参考答案。', source_url: 'obsidian://open?file=q', duplicate: false, member_id: space.members[0].id, kind: 'obsidian' }]
      if (operation === 'space_create_note_connection') { writes.push(route.request().postDataJSON()); data = { id: 'new-connection' } }
      if (operation === 'space_resolve_note_conflict') { pending = false; data = { resolved: true } }
      await route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(data) })
    })
    await page.goto('http://127.0.0.1:5175/artifacts/note-ui-fixture.html')
    await page.getByRole('button', { name: '连接笔记与待处理' }).click()
    await page.getByText('数据库为什么需要索引？', { exact: true }).waitFor()
    await page.locator('.library-screen').evaluate(async el => { await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))) })
    await page.screenshot({ path: `artifacts/note-settings-${name}.png`, fullPage: true })
    const overflow = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, offenders: [...document.querySelectorAll('*')].filter(el => el.getBoundingClientRect().right > innerWidth + 1).map(el => `${el.tagName}.${el.className}`).slice(0, 8) }))
    assert.equal(overflow.scroll <= overflow.width, true, JSON.stringify(overflow))
    await page.getByRole('button', { name: '生成连接配置' }).click()
    await page.getByLabel('连接配置', { exact: true }).waitFor()
    assert.equal(writes.length, 1); assert.equal(writes[0].p_member, space.members[0].id)
    await page.getByRole('button', { name: '采用笔记版本', exact: true }).click()
    await page.getByText('没有需要选择的版本。').waitFor()
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await page.getByRole('button', { name: '消息队列如何保证消息不丢失？', exact: true }).click()
    assert.equal(await page.getByTitle('题目匹配：消息可靠性', { exact: true }).count(), 1)
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    await page.getByText('保存后自动补充，也可手动调整；用空格或逗号分隔', { exact: true }).waitFor()
    await page.locator('.library-screen').evaluate(async el => { await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))) })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.screenshot({ path: `artifacts/note-settings-auto-tags-${name}.png`, fullPage: true })
    await page.close()
  }
  await browser.close(); browser = null
  process.stdout.write('连接配置与冲突处理：桌面和手机浏览器通过。\n')

  profile = await mkdtemp(path.join(os.tmpdir(), 'learnmate-extension-test-'))
  const extensionPath = path.join(root, 'artifacts/connectors/yuque')
  extension = await chromium.launchPersistentContext(profile, { channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] })
  const worker = extension.serviceWorkers()[0] ?? await extension.waitForEvent('serviceworker', { timeout: 15000 })
  await worker.evaluate(async () => { await chrome.storage.local.set({ config: { url: 'https://www.yuque.com', anonKey: 'fake', token: 'a'.repeat(64) } }) })
  const requests = [], known = new Set()
  await extension.route('https://www.yuque.com/**', async route => {
    if (route.request().url().includes('/rpc/note_receive')) {
      const data = route.request().postDataJSON(); requests.push(data)
      await route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ items: data.p_items.map(item => {
        const status = known.has(item.item_key) ? 'unchanged' : 'created'; known.add(item.item_key)
        return { namespace: item.namespace, document_key: item.document_key, item_key: item.item_key, status, revision: 1, question_id: 'q' }
      }) }) }); return
    }
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<meta charset="utf-8"><h1 id="article-title">java集合</h1><article id="content"><div><h2 id="q1">1. HashMap 为什么扩容？</h2><p style="display:none">达到阈值后扩容。</p><h2 id="q2"><span class="ne-heading-number">2</span><ne-text>负载因子有什么作用？</ne-text></h2><p>计算扩容阈值。</p><table class="ne-table"><tr><td><ne-p><ne-text ne-bold="true">对比维度</ne-text><span ne-filler="block"><br></span></ne-p></td><td><ne-text>数组</ne-text></td><td><ne-text>链表</ne-text></td></tr><tr><td><ne-text>随机访问</ne-text></td><td>O(1)</td><td>O(n)</td></tr></table></div></article><aside><a href="#q1">第一题</a><a href="#q2">第二题</a></aside>' })
  })
  const page = await extension.newPage(); await page.goto('https://www.yuque.com/test/interviews/java')
  assert.equal(await page.locator('#q1').innerHTML(), '1. HashMap 为什么扩容？')
  assert.equal(await page.locator('#content [data-learnmate]').count(), 0)
  await page.getByRole('button', { name: '发送此题：HashMap 为什么扩容？', exact: true }).click()
  await page.getByRole('status').filter({ hasText: '新增 1 题' }).waitFor()
  await page.getByRole('button', { name: '发送此题：HashMap 为什么扩容？', exact: true }).click()
  await page.getByRole('status').filter({ hasText: '未变化 1 题' }).waitFor()
  assert.equal(requests[1].p_items[0].base_revision, 1)
  await page.getByRole('button', { name: '发送本篇 · 2题' }).click()
  await page.getByRole('status').filter({ hasText: '新增 1 题，更新 0 题，未变化 1 题' }).waitFor()
  assert.equal(requests[2].p_items.length, 2)
  assert.equal(requests[0].p_items[0].answer_markdown, '达到阈值后扩容。')
  const tableAnswer = requests[2].p_items[1].answer_markdown
  assert.equal(requests[2].p_items[1].title, '负载因子有什么作用？')
  assert.ok(tableAnswer.includes('| **对比维度** | 数组 | 链表 |'))
  assert.ok(!tableAnswer.includes('<table'))
  const preview = await extension.newPage()
  await preview.goto('http://127.0.0.1:5175/artifacts/note-ui-fixture.html')
  await preview.evaluate(async text => {
    const { createApp } = await import('/node_modules/.vite/deps/vue.js')
    const { default: Answer } = await import('/src/lib/MarkdownAnswer.vue')
    const target = document.createElement('section'); target.id = 'table-preview'; document.body.append(target)
    createApp(Answer, { text }).mount(target)
  }, tableAnswer)
  assert.equal(await preview.locator('#table-preview table').count(), 1)
  assert.equal(await preview.locator('#table-preview th').count(), 3)
  assert.equal(await preview.locator('#table-preview td').count(), 3)
  await preview.locator('#table-preview').screenshot({ path: 'artifacts/note-settings-table.png' })
  await preview.close()
  await page.evaluate(() => {
    const heading = document.createElement('h2'); heading.id = 'q3'; heading.append('3. 延迟加载的答案')
    const toggle = document.createElement('button'); toggle.setAttribute('aria-expanded', 'false'); toggle.textContent = '展开'
    toggle.onclick = () => {
      const open = toggle.getAttribute('aria-expanded') === 'true'; toggle.setAttribute('aria-expanded', String(!open))
      if (open) document.querySelector('#lazy-answer')?.remove()
      else { const answer = document.createElement('p'); answer.id = 'lazy-answer'; answer.textContent = '异步挂载的完整答案。'; heading.after(answer) }
    }
    heading.append(toggle); document.querySelector('#content > div').append(heading)
    const anchor = document.createElement('a'); anchor.href = '#q3'; anchor.textContent = '第三题'; document.querySelector('aside').append(anchor)
  })
  await page.getByRole('button', { name: '发送此题：延迟加载的答案', exact: true }).click()
  await page.getByRole('status').filter({ hasText: '新增 1 题，更新 0 题，未变化 0 题' }).waitFor()
  assert.equal(requests[3].p_items[0].answer_markdown, '异步挂载的完整答案。')
  assert.equal(await page.locator('#q3 > button[aria-expanded]').getAttribute('aria-expanded'), 'false')
  await page.getByRole('button', { name: '选择题目…' }).click()
  await page.getByRole('dialog').getByRole('checkbox').nth(1).uncheck(); await page.getByRole('dialog').getByRole('checkbox').nth(2).uncheck()
  await page.getByRole('button', { name: '发送所选题目' }).click()
  await page.getByRole('status').filter({ hasText: '未变化 1 题' }).waitFor()
  assert.equal(requests[4].p_items.length, 1); assert.equal(requests[4].p_items[0].item_key, 'q1')
  process.stdout.write('语雀扩展：隔离浏览器内单题、整篇、多选、自动展开、状态恢复和重复发送通过。\n')
} finally {
  await browser?.close(); await extension?.close(); server.kill()
  await unlink(fixture).catch(() => {})
  if (profile && path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep + 'learnmate-extension-test-')) await rm(profile, { recursive: true, force: true })
}
