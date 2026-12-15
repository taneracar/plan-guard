import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

test.beforeEach(({ page }) => page.goto('/'))

test('shows each query with its cost before and after', async ({ page }) => {
  const card = page.getByRole('article').filter({ hasText: 'Driver sign-in by email' })
  const pages = async (row: number) => Number((await card.locator('.value b').nth(row).innerText()).replace(',', ''))
  expect(await pages(0)).toBeGreaterThan(await pages(1) * 10)
  const width = async (row: number) => (await card.locator('.bar').nth(row).boundingBox())!.width
  expect((await width(1)) / (await width(0))).toBeCloseTo((await pages(1)) / (await pages(0)), 1)
})

test('opens the plans from the keyboard', async ({ page }) => {
  const summary = page.getByText('SQL and plans for Page 101')
  await summary.focus()
  await page.keyboard.press('Enter')
  const card = page.getByRole('article').filter({ has: summary })
  await expect(card.getByLabel('Plan before')).toContainText('Seq Scan on pings')
  await expect(card.getByLabel('Plan after')).toContainText('Index Scan on pings_campaign_time')
  await expect(card).toContainText('same 50 rows')
})

test('rejects the unsafe migrations and says which lock is to blame', async ({ page }) => {
  const unsafe = page.getByRole('region', { name: 'What the check rejects' })
  await expect(unsafe.getByText('✕ Rejected')).toHaveCount(7)
  await expect(unsafe.getByRole('article').filter({ hasText: 'validate_in_same_transaction' })).toContainText('taken by statement 2')
  await expect(page.getByRole('region', { name: 'Migrations in this change' }).getByText('✓ Passes')).toHaveCount(5)
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`has no accessibility violations or sideways scroll in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)))
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  })
}
