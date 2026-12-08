import { randomBytes, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test'

const options = { auth: { persistSession: false, autoRefreshToken: false } }
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true })
const showQuestions = async (page: Page) => {
  const toggle = page.locator('.mobile-review-switch button')
  if (await toggle.isVisible() && !await page.locator('.review-screen').evaluate(el => el.classList.contains('show-question-list'))) await toggle.click()
}
const showCurrent = async (page: Page) => {
  const toggle = page.locator('.mobile-review-switch button')
  if (await toggle.isVisible() && await page.locator('.review-screen').evaluate(el => el.classList.contains('show-question-list'))) await toggle.click()
}
const openFilters = async (page: Page) => {
  await showQuestions(page)
  const trigger = page.getByRole('button', { name: '筛选题目', exact: true })
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
}
const count = (page: Page, label: string) => page.locator('.count-filters').getByRole('button', { name: new RegExp('^' + label + '\\s') })
const dayPlus = (day: string, n: number) => { const value = new Date(`${day}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + n); return value.toISOString().slice(0, 10) }
async function open(browser: Browser, info: TestInfo, key: string, name: string, contexts: BrowserContext[], pages: Page[]) {
  const use = info.project.use
  const context = await browser.newContext({ baseURL: use.baseURL, viewport: use.viewport, isMobile: use.isMobile, hasTouch: use.hasTouch })
  contexts.push(context)
  const page = await context.newPage(); pages.push(page)
  await page.goto(`/#space=${encodeURIComponent(key)}`)
  await expect(page.locator('.role-picker button')).toHaveCount(3)
  await page.locator('.role-picker').getByRole('button', { name, exact: true }).click()
  await expect(page.locator('.role-switch button[aria-pressed="true"]')).toHaveText(name)
  return page
}
async function progress(admin: SupabaseClient, spaceId: string, roleId: string, questionId: string) {
  const { data, error } = await admin.from('learning_progress').select('*').eq('space_id', spaceId).eq('learner_id', roleId).eq('question_id', questionId).single()
  if (error || !data) throw error || new Error('Missing progress')
  return data
}

test.skip('三成员真实流程：试答后加入、最后评价撤销、追加导入及独立时间记录', async ({ browser }, info) => {
  test.setTimeout(120_000)
  const url = process.env.E2E_BACKEND_URL!
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(url).hostname)
  const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, options)
  const spaceId = randomUUID(), key = randomBytes(32).toString('base64url'), prefix = spaceId.slice(0, 8)
  const contexts: BrowserContext[] = [], pages: Page[] = [], errors: string[] = []
  const userIds = new Set<string>()
  const { data: created, error: createError } = await admin.rpc('admin_create_space', { p_id: spaceId, p_key: key, p_title: '浏览器产品验收', p_names: ['甲', '乙', '丙'] })
  if (createError) throw createError
  const role = Object.fromEntries(created.members.map((member: { id: string; nickname: string }) => [member.nickname, member.id]))
  try {
    const a = await open(browser, info, key, '甲', contexts, pages)
    const b = await open(browser, info, key, '乙', contexts, pages)
    const c = await open(browser, info, key, '丙', contexts, pages)
    for (const page of pages) page.on('pageerror', error => errors.push(error.message))
    const partnerTitle = `${prefix}乙的题`
    await nav(b, '题库').click(); await b.getByRole('button', { name: '新增题目', exact: true }).click()
    const editor = b.locator('form.editor')
    await editor.getByLabel('题目', { exact: true }).fill(partnerTitle)
    await editor.getByLabel(/答案（Markdown/).fill('原答案')
    await editor.getByLabel(/标签（可留空/).fill('操作系统')
    await editor.getByRole('button', { name: '保存到题库' }).click()
    await expect(editor).toHaveCount(0)
    const { data: question, error: questionError } = await admin.from('questions').select('id').eq('space_id', spaceId).eq('title', partnerTitle).single()
    if (questionError || !question) throw questionError || new Error('Missing question')
    await expect(count(a, '待答')).toHaveText('待答 0')
    await openFilters(a); await a.getByLabel('题目范围', { exact: true }).selectOption('trial'); await showCurrent(a)
    await expect(count(a, '待答')).toHaveText('待答 1')
    await a.getByRole('button', { name: /看答案/ }).click(); await a.getByRole('button', { name: /未掌握/ }).click()
    await expect(a.getByText('试答已记录，未加入学习，不生成复习日期。')).toBeVisible()
    await showQuestions(a); await a.locator('.queue-row').filter({ hasText: partnerTitle }).getByRole('button').click()
    await a.getByRole('button', { name: '加入我的学习清单', exact: true }).click()
    await openFilters(a); await expect(a.getByLabel('题目范围', { exact: true })).toHaveValue('learning'); await showCurrent(a)
    await expect(count(a, '待答')).toHaveText('待答 1')
    await expect(count(a, '已答')).toHaveText('已答 0')
    let current = await progress(admin, spaceId, role['甲'], question.id)
    const day: string = current.due_date
    expect(current.stage).toBe(1)
    // 私有测试空间内明确建立历史评价，用真实页面验证第4档链路。
    const { error: updateError } = await admin.from('learning_progress').update({ stage: 4, version: 2, first_learned_on: dayPlus(day, -1) }).eq('space_id', spaceId).eq('learner_id', role['甲']).eq('question_id', question.id)
    if (updateError) throw updateError
    const { error: historyError } = await admin.from('review_records').insert({ space_id: spaceId, request_id: randomUUID(), actor_id: role['甲'], learner_id: role['甲'], question_id: question.id, question_version: 1, mode: 'personal', rating: 'mastered', business_date: dayPlus(day, -1), seen_date: dayPlus(day, -1), expected_version: 1, before_snapshot: { stage: 3, reinforcement: false, due_date: dayPlus(day, -1), first_learned_on: dayPlus(day, -1), version: 1 }, after_due_date: day, after_version: 2, is_trial: false })
    if (historyError) throw historyError
    await openFilters(a); await a.getByRole('button', { name: '刷新题单' }).click(); await showCurrent(a)
    await expect(a.locator('.card-top')).toContainText('第4档')
    await a.getByRole('button', { name: /看答案/ }).click()
    await a.getByLabel('留待再问（仅今天有效）').check()
    await a.getByRole('button', { name: /未掌握/ }).click()
    await expect(count(a, '待答')).toHaveText('待答 0')
    await expect(count(a, '再问')).toHaveText('再问 1')
    await a.getByRole('button', { name: /继续再问/ }).click()
    await a.getByRole('button', { name: /看答案/ }).click(); await a.getByRole('button', { name: /已掌握/ }).click()
    await expect(count(a, '再问')).toHaveText('再问 0')
    current = await progress(admin, spaceId, role['甲'], question.id)
    expect(current.stage).toBe(5); expect(current.due_date).toBe(dayPlus(day, 15))
    await a.getByRole('button', { name: '撤销上次评价' }).click()
    await expect(a.getByText('已撤销上次评价。')).toBeVisible()
    current = await progress(admin, spaceId, role['甲'], question.id)
    expect(current.stage).toBe(3); expect(current.reinforcement).toBe(true); expect(current.due_date).toBe(dayPlus(day, 1))
    expect((await progress(admin, spaceId, role['乙'], question.id)).stage).toBe(1)

    await nav(c, '题库').click(); await c.getByRole('button', { name: '粘贴语雀题目' }).click()
    const panel = c.locator('section.import')
    const firstTitle = `${prefix}导入甲`, emptyTitle = `${prefix}导入乙`
    await panel.getByLabel(/粘贴内容/).fill(`# ${firstTitle}\n[[笔记|可读答案]] #操作系统`)
    await panel.getByRole('button', { name: '解析预览', exact: true }).click()
    await expect(panel.locator('.preview-item')).toHaveCount(1)
    await panel.locator('.preview-item').first().getByLabel('答案（Markdown）', { exact: true }).fill('手工保留答案')
    await panel.locator('.preview-item').first().getByLabel('标签（可删改、可留空）', { exact: true }).fill('手工标签')
    await panel.getByLabel(/粘贴内容/).evaluate((element, title) => {
      const data = new DataTransfer(); data.setData('text/plain', `# ${title}`); data.setData('text/html', `<h1>${title}</h1>`)
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    }, emptyTitle)
    await expect(panel.locator('.preview-item')).toHaveCount(2)
    await expect(panel.locator('.preview-item').first().getByLabel('答案（Markdown）', { exact: true })).toHaveValue('手工保留答案')
    await expect(panel.locator('.preview-item').first().getByLabel('标签（可删改、可留空）', { exact: true })).toHaveValue('手工标签')
    await panel.getByRole('button', { name: '确认导入', exact: true }).click()
    await expect(c.getByText('已导入 2 题，新增 2 条学习记录。')).toBeVisible()
    await c.locator('.tag-label select').selectOption('手工标签')
    await expect(c.locator('.library-row')).toHaveCount(1)
    await expect(c.locator('.library-row')).toContainText(firstTitle)
    await c.locator('.tag-label select').selectOption('')
    await nav(c, '今日复习').click()
    await expect(count(c, '待答')).toHaveText('待答 2')
    await showQuestions(c)
    await c.locator('.queue-row').filter({ hasText: emptyTitle }).getByRole('button').click()
    await expect(c.locator('.review-card')).toContainText('暂无参考答案')
    await c.getByRole('button', { name: /已掌握/ }).click()
    await expect(count(c, '已答')).toHaveText('已答 1')

    await nav(a, '日程').click(); await nav(c, '日程').click()
    await a.getByLabel('记录归属成员', { exact: true }).selectOption(role['甲'])
    await c.getByLabel('记录归属成员', { exact: true }).selectOption(role['甲'])
    await Promise.all([a.getByRole('button', { name: '开始记录', exact: true }).click(), c.getByRole('button', { name: '开始记录', exact: true }).click()])
    await expect.poll(async () => { const { count } = await admin.from('schedules').select('*', { count: 'exact', head: true }).eq('space_id', spaceId).is('ends_at', null); return count }).toBe(1)
    const { data: running, error: runningError } = await admin.from('schedules').select('*').eq('space_id', spaceId).is('ends_at', null).single()
    if (runningError || !running) throw runningError || new Error('Missing running record')
    expect(running.member_id).toBe(role['甲']); expect(running.version).toBe(1)
    await c.reload(); await nav(c, '日程').click()
    await c.locator('.fc-event').filter({ hasText: '进行中' }).first().click()
    const form = c.locator('.schedule-form')
    await form.getByLabel('标题（可空）', { exact: true }).fill('补记时间')
    await form.locator('input[type="datetime-local"]').nth(0).fill(`${day}T19:43`)
    await form.locator('input[type="datetime-local"]').nth(1).fill(`${day}T20:08`)
    await form.getByRole('button', { name: '保存', exact: true }).click()
    await expect(c.getByText('记录已保存。')).toBeVisible()
    const { data: ended, error: endedError } = await admin.from('schedules').select('*').eq('id', running.id).single()
    if (endedError || !ended) throw endedError || new Error('Missing ended record')
    expect(ended.member_id).toBe(role['甲']); expect(Date.parse(ended.ends_at) - Date.parse(ended.starts_at)).toBe(25 * 60_000)
    await expect(c.locator('.fc-event').filter({ hasText: '补记时间' }).first()).toContainText('25 分钟')
    expect(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await nav(a, '今日复习').click()
    await showCurrent(a)
    if (!info.project.use.isMobile) {
      expect(await a.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true)
    }
    expect(errors).toEqual([])
  } finally {
    // 仅收集本次页面及本次空间的匿名用户，绝不按全站用户差集删除。
    for (const page of pages) {
      try { const id = await page.evaluate(() => { for (const [key, value] of Object.entries(localStorage)) if (key.startsWith('sb-') && key.endsWith('-auth-token')) { try { return JSON.parse(value).user?.id || null } catch {} } return null }); if (id) userIds.add(id) } catch {}
    }
    const { data: sessions } = await admin.from('space_sessions').select('session_id').eq('space_id', spaceId)
    for (const session of sessions || []) userIds.add(session.session_id)
    for (const table of ['question_tags', 'trial_states', 'review_records', 'learning_progress', 'question_uploads', 'schedules', 'tags', 'questions', 'members', 'space_sessions', 'import_batches']) {
      const { error } = await admin.from(table).delete().eq('space_id', spaceId); if (error) console.error(`清理本次 ${table}: ${error.message}`)
    }
    await admin.from('spaces').delete().eq('id', spaceId)
    for (const id of userIds) await admin.auth.admin.deleteUser(id)
    for (const context of contexts) await context.close()
  }
})
