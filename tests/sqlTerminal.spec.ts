import { expect, setupTest, test } from './utils'

test.beforeEach(async ({ page }) => {
  await setupTest(page)
})

test('counts all SQL results and displays the first 1000 rows', async ({ page }) => {
  await page.evaluate(() => {
    window.Worker = class extends Worker {
      override postMessage(message: unknown, options?: Transferable[] | StructuredSerializeOptions) {
        const data = (message as { data?: unknown[] })?.data
        const createView = 'CREATE VIEW siri_vehicle_locations AS'
        if (typeof data?.[1] === 'string' && data[1].startsWith(createView)) {
          data[1] = `${createView} SELECT * FROM range(12345)`
        }
        super.postMessage(message, Array.isArray(options) ? { transfer: options } : options)
      }
    }
  })
  await page.waitForLoadState('networkidle')
  await page.keyboard.type('sql')
  const terminal = page.getByRole('region', { name: 'טרמינל SQL' })
  const input = terminal.getByRole('textbox')
  await input.fill('SELECT * FROM siri_vehicle_locations')
  await input.press('Enter')
  await expect(terminal.locator('tbody tr')).toHaveCount(1000, { timeout: 20000 })
  await expect(terminal.locator('tbody tr').last()).toHaveText('999')
  await expect(terminal).toContainText('12345')
})

test('typing sql opens the SQL terminal', async ({ page }) => {
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('region', { name: 'טרמינל SQL' })).toBeHidden()
  await page.keyboard.type('sql')
  await expect(page.getByRole('region', { name: 'טרמינל SQL' })).toBeVisible()
})
