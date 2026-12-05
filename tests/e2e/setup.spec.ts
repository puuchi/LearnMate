import { expect, test } from '@playwright/test'

test('未配置时明确提示，不模拟登录、保存，无横向溢出', async ({ page }) => {
  const failures: string[] = []
  page.on('pageerror', e => failures.push(e.message))
  await page.goto('/')
  await expect(page).toHaveTitle('双人学习')
  await expect(page.getByRole('heading', { name: '后端未配置', exact: true })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/里程碑|一起学|记得更久|待接入/)
  await expect(page.getByRole('button', { name: '登录', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect(failures).toEqual([])
})
