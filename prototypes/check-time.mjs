import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'

const base = process.env.TIME_PROTOTYPE_URL || 'http://127.0.0.1:5178/prototypes'
const output = 'artifacts/time-prototypes'
await mkdir(output, { recursive: true })
const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {})

try {
  for (const layout of ['week', 'day']) {
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        isMobile: mobile,
        hasTouch: mobile,
      })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(base + '/' + layout + '.html')
      await expect(page.getByRole('heading', { name: '学习时间' })).toBeVisible()
      await expect(page.locator('.grid-date')).toHaveCount(layout === 'week' ? 7 : 1)
      await expect(page.locator('.grid-date.selected .members-head button')).toHaveCount(3)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), mobile ? 390 : 1440)
      await page.screenshot({ path: output + '/' + layout + (mobile ? '-mobile' : '-desktop') + '.png', animations: 'disabled' })

      const header = page.getByRole('button', { name: '12 月 2 日，小陈的记录操作' })
      const lane = page.getByLabel('12 月 2 日，小陈的时间列，按 Enter 记录，方向键微调', { exact: true })
      if (mobile) {
        const box = await lane.boundingBox()
        assert.ok(box)
        await page.touchscreen.tap(box.x + box.width / 2, box.y + 8.2 * 72)
        await expect(page.getByRole('dialog')).toBeVisible()
        await page.getByRole('button', { name: '补录一段时间' }).tap()
      } else {
        const box = await lane.boundingBox()
        assert.ok(box)
        await page.mouse.move(box.x + box.width / 2, box.y + 8 * 72 + 10)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2, box.y + 8 * 72 + 40, { steps: 8 })
        await page.mouse.up()
        await expect(page.getByRole('status')).toContainText('25 分钟')
        const block = page.getByRole('button', { name: '小陈，未命名记录，08:10到08:35' })
        await expect(block).toBeVisible()
        const edge = await block.locator('..').locator('.end-edge').boundingBox()
        assert.ok(edge)
        await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
        await page.mouse.down()
        await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 + 12, { steps: 6 })
        await page.mouse.up()
        await expect(page.getByRole('status')).toContainText('35 分钟')
        await page.getByRole('button', { name: '小陈，未命名记录，08:10到08:45' }).click()
      }
      await page.getByLabel('事项').fill('核验补录')
      await page.getByLabel('开始', { exact: true }).fill('2026-12-02T19:43')
      await page.getByLabel('结束', { exact: true }).fill('2026-12-02T20:08')
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await expect(page.getByRole('status')).toContainText('19:43–20:08，25 分钟')

      await header.click()
      await page.getByRole('button', { name: '从此刻开始' }).click()
      await expect(page.getByRole('button', { name: '小陈进行中' })).toBeVisible()
      await page.reload()
      await page.getByRole('button', { name: '小陈进行中' }).click()
      await expect(page.getByLabel('开始', { exact: true })).toHaveValue('2026-12-02T10:50')
      await page.getByLabel('结束', { exact: true }).fill('2026-12-02T11:05')
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await expect(page.getByRole('status')).toContainText('15 分钟')

      await page.getByRole('button', { name: '下一周' }).click()
      await expect(page.locator('.event')).toHaveCount(0)
      await page.getByRole('button', { name: '今天', exact: true }).click()
      await expect(page.locator('.grid-date.selected .members-head button')).toHaveCount(3)
      assert.deepEqual(errors, [])
      await page.close()
      console.log(layout, mobile ? 'mobile' : 'desktop', 'passed')
    }
  }
} finally {
  await browser.close()
}
