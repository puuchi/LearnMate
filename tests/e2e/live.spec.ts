import { randomBytes, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test'

// 本地真实 Supabase 上的双设备验收：同一私密链接、两个独立浏览器上下文、各自选角色。
const options = { auth: { persistSession: false, autoRefreshToken: false } }

function config() {
  const url = process.env.E2E_BACKEND_URL!
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(url).hostname)
  return { url, anon: process.env.SUPABASE_ANON_KEY!, admin: process.env.SUPABASE_SERVICE_ROLE_KEY! }
}

async function anonymousIds(admin: SupabaseClient) {
  const ids: string[] = []
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 })
    if (error) throw error
    for (const user of data.users) if (user.app_metadata?.provider === 'anonymous') ids.push(user.id)
    if (data.users.length < 100) break
  }
  return new Set(ids)
}

function shanghaiInput(date: Date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date).replace(' ', 'T')
}

const nav = (page: Page, name: string) => page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true })
const activeRole = (page: Page) => page.locator('.role-switch button[aria-pressed="true"]')

async function openSpace(browser: Browser, testInfo: TestInfo, key: string, nickname: string) {
  const use = testInfo.project.use
  const context = await browser.newContext({
    baseURL: use.baseURL,
    viewport: use.viewport ?? { width: 1440, height: 900 },
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    deviceScaleFactor: use.deviceScaleFactor,
  })
  const page = await context.newPage()
  await page.goto(`/#space=${encodeURIComponent(key)}`)
  await page.locator('.role-picker').getByRole('button', { name: nickname, exact: true }).click()
  await expect(activeRole(page)).toHaveText(nickname)
  return { context, page }
}

test('私密链接双设备：角色独立、上传归属、再练撤销、导入去重、共同日程', async ({ browser }, testInfo) => {
  const { url, anon, admin: adminKey } = config()
  expect(anon.length).toBeGreaterThan(0)
  const admin = createClient(url, adminKey, options)
  const spaceId = randomUUID()
  const spaceKey = randomBytes(32).toString('base64url')
  const titleA = `小玲验收题 ${spaceId.slice(0, 8)}`
  const titleB = `小陈验收题 ${spaceId.slice(0, 8)}`
  const before = await anonymousIds(admin)
  const contexts: BrowserContext[] = []
  const pages: Page[] = []
  const failures: string[] = []

  try {
    const { error: createError } = await admin.rpc('admin_create_space', {
      p_id: spaceId, p_key: spaceKey, p_title: '浏览器验收', p_names: ['小玲', '小陈'],
    })
    if (createError) throw createError

    const a = await openSpace(browser, testInfo, spaceKey, '小玲')
    const b = await openSpace(browser, testInfo, spaceKey, '小陈')
    contexts.push(a.context, b.context)
    pages.push(a.page, b.page)
    for (const page of pages) page.on('pageerror', error => failures.push(error.message))

    // 小玲新增一题并标记今天学了。
    await nav(a.page, '题库').click()
    await a.page.getByRole('button', { name: '新增题目', exact: true }).click()
    const editor = a.page.locator('form.editor')
    await editor.getByLabel('题目', { exact: true }).fill(titleA)
    await editor.getByLabel(/答案（Markdown/).fill('小玲的答案：一致性、隔离性。')
    await editor.getByLabel('来源', { exact: true }).fill('本地验收')
    await editor.getByRole('button', { name: '保存到题库' }).click()
    await expect(a.page.locator('.library-row').filter({ hasText: titleA })).toContainText('小玲 上传')
    await a.page.getByLabel(`选择 ${titleA}`).check()
    await a.page.getByRole('button', { name: '标记今天学了' }).click()
    await expect(a.page.locator('.selection-bar')).toHaveCount(0)

    // 小陈题库能看到同一空间全部题，但今日没有待复习：上传与进度按角色独立。
    await nav(b.page, '题库').click()
    await expect(b.page.locator('.library-tools')).toContainText('共 1 题')
    await nav(b.page, '今日复习').click()
    await expect(b.page.locator('.review-toolbar')).toContainText('待复习 0')

    // 小玲答题、稍后再练、取消、撤销，全程不影响小陈。
    await nav(a.page, '今日复习').click()
    await expect(a.page.locator('.review-toolbar')).toContainText('待复习 1')
    await a.page.getByRole('button', { name: /开始复习 · 1 题/ }).click()
    await a.page.getByRole('button', { name: /看答案/ }).click()
    await expect(a.page.locator('.review-card .answer')).toContainText('一致性')
    await a.page.getByRole('button', { name: /未掌握/ }).click()
    await expect(a.page.getByText(/已保存，下次复习/)).toBeVisible()
    await expect(a.page.locator('.review-toolbar')).toContainText('已完成 1')
    await a.page.locator('details.completed > summary').click()
    await a.page.locator('.done-item').filter({ hasText: titleA }).getByRole('button', { name: '稍后再练' }).click()
    await expect(a.page.getByText('已加入稍后再练。')).toBeVisible()
    await expect(a.page.locator('.review-toolbar')).toContainText('待复习 1')
    await a.page.getByRole('button', { name: '取消再练' }).click()
    await expect(a.page.getByText('已取消稍后再练。')).toBeVisible()
    await a.page.getByRole('button', { name: '撤销上次评价' }).click()
    await expect(a.page.getByText('已撤销上次评价。')).toBeVisible()

    await b.page.getByRole('button', { name: '刷新题单' }).click()
    await expect(b.page.locator('.review-toolbar')).toContainText('待复习 0')
    await nav(b.page, '题库').click()
    await expect(b.page.locator('.library-row').filter({ hasText: titleA })).toBeVisible()

    // 小陈用粘贴导入上传两题，再粘一次走复用，不重复建题。
    const paste = [`1. ${titleB} 甲`, '小陈答案甲。', `2. ${titleB} 乙`, '小陈答案乙。'].join('\n')
    await b.page.getByRole('button', { name: '粘贴语雀题目' }).click()
    const importPanel = b.page.locator('section.import')
    await importPanel.getByLabel(/粘贴内容/).fill(paste)
    await importPanel.getByRole('button', { name: '解析预览' }).click()
    await expect(importPanel.locator('.preview-item')).toHaveCount(2)
    await importPanel.getByRole('button', { name: '确认导入' }).click()
    await expect(b.page.getByText('已导入 2 题，首学 2 题。')).toBeVisible()
    await expect(b.page.locator('.library-tools')).toContainText('共 3 题')

    await b.page.getByRole('button', { name: '粘贴语雀题目' }).click()
    await b.page.locator('section.import').getByLabel(/粘贴内容/).fill(paste)
    await b.page.locator('section.import').getByRole('button', { name: '解析预览' }).click()
    await expect(b.page.locator('.preview-item .duplicate')).toHaveCount(2)
    await b.page.locator('section.import').getByRole('button', { name: '确认导入' }).click()
    await expect(b.page.getByText('已导入 2 题，首学 0 题。')).toBeVisible()
    await expect(b.page.locator('.library-tools')).toContainText('共 3 题')

    // 共同日程：小玲新建，小陈改期，小玲重新进入能看到。
    const start = new Date(Date.now() + 26 * 3600 * 1000)
    const end = new Date(start.getTime() + 3600 * 1000)
    await nav(a.page, '学习日程').click()
    await a.page.getByRole('button', { name: '新建日程', exact: true }).click()
    const scheduleForm = a.page.locator('.schedule-form')
    await scheduleForm.getByLabel('标题').fill('共同复习')
    await scheduleForm.getByLabel('开始').fill(shanghaiInput(start))
    await scheduleForm.getByLabel('结束').fill(shanghaiInput(end))
    await scheduleForm.getByLabel('小陈').check()
    await scheduleForm.getByRole('button', { name: '保存', exact: true }).click()
    await expect(a.page.getByText('日程已保存。')).toBeVisible()

    await nav(b.page, '学习日程').click()
    // 手机默认日视图，切到周视图才能看到明天的安排。
    await b.page.locator('.fc-timeGridWeek-button').click()
    const event = b.page.locator('.fc-event').filter({ hasText: '共同复习' })
    await expect(event).toBeVisible()
    await event.click()
    await b.page.locator('.schedule-form').getByLabel('标题').fill('共同复习（改期）')
    await b.page.locator('.schedule-form').getByRole('button', { name: '保存', exact: true }).click()
    await expect(b.page.getByText('日程已保存。')).toBeVisible()
    await expect(b.page.locator('.fc-event').filter({ hasText: '共同复习（改期）' })).toBeVisible()

    await nav(a.page, '今日复习').click()
    await nav(a.page, '学习日程').click()
    await a.page.locator('.fc-timeGridWeek-button').click()
    await expect(a.page.locator('.fc-event').filter({ hasText: '共同复习（改期）' })).toBeVisible()

    // 同一设备切换角色看到的是另一个角色自己的进度。
    await a.page.getByRole('group', { name: '答题角色' }).getByRole('button', { name: '小陈', exact: true }).click()
    await expect(activeRole(a.page)).toHaveText('小陈')
    await nav(a.page, '今日复习').click()
    await expect(a.page.locator('.review-toolbar')).toContainText('待复习 2')
    await a.page.getByRole('group', { name: '答题角色' }).getByRole('button', { name: '小玲', exact: true }).click()
    await expect(activeRole(a.page)).toHaveText('小玲')
    await expect(a.page.locator('.review-toolbar')).toContainText('待复习 1')

    for (const page of pages) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    expect(failures).toEqual([])
  } finally {
    for (const table of ['import_batches', 'schedules', 'review_records', 'learning_progress', 'question_uploads', 'questions', 'members', 'space_sessions']) {
      const { error } = await admin.from(table).delete().eq('space_id', spaceId)
      if (error) console.error(`清理验收 ${table} 失败：`, error.message)
    }
    const { error: spaceError } = await admin.from('spaces').delete().eq('id', spaceId)
    if (spaceError) console.error('清理验收空间失败：', spaceError.message)
    const after = await anonymousIds(admin)
    for (const id of after) {
      if (before.has(id)) continue
      const { error } = await admin.auth.admin.deleteUser(id)
      if (error) console.error('清理验收匿名会话失败：', error.message)
    }
    for (const context of contexts) await context.close()
  }
})