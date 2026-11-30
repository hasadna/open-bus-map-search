import { expect, setupTest, test } from './utils'

test.beforeEach(async ({ page }) => {
  await setupTest(page)
})

test('typing sql opens the SQL terminal', async ({ page }) => {
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('region', { name: 'SQL terminal' })).toBeHidden()
  await page.keyboard.type('sql')
  await expect(page.getByRole('region', { name: 'SQL terminal' })).toBeVisible()
})
