import type { Page } from '@playwright/test'
import {
  clearInputField,
  expect,
  harOptions,
  setupTest,
  test,
  verifyDateFromParameter,
  visitPage,
  waitForMapIdle,
  waitForSkeletonsToHide,
} from './utils'

// A ping renders as one of several shapes, so match the class they share, not one shape's asset.
const BUS_MARKER_SELECTOR = '.leaflet-marker-pane > .vehicle-ping-marker'
const STATION_MARKER_SELECTOR = '.leaflet-marker-pane > img[src$="marker-bus-stop.png"]'

async function selectOperator(page: Page, operatorName = 'אודליה מוניות בעמ') {
  await page.getByLabel('חברה מפעילה').click()
  await page.getByRole('option', { name: operatorName, exact: true }).click()
}

async function fillLineNumber(page: Page, lineNumber = '16') {
  await page.getByRole('combobox', { name: 'מספר קו' }).fill(lineNumber)
}

async function selectRoute(
  page: Page,
  routeName = 'תחנת מוניות רמת גן דרך הטייסים-תל אביב יפו ⟵ תחנת מוניות תל אביב הכובשים-תל אביב יפו',
) {
  await page.getByLabel(/בחירת מסלול נסיעה/).click()
  await page.getByRole('option', { name: routeName }).click()
}

async function selectStartTime(page: Page, time = '04:30') {
  await page.getByLabel('בחירת שעת התחלה').click()
  await page.getByRole('option', { name: time }).click()
}

test.describe('Single line page tests', () => {
  test.beforeEach(async ({ page, advancedRouteFromHAR }) => {
    await setupTest(page)
    await advancedRouteFromHAR('tests/HAR/singleline.har', harOptions)
    await visitPage(page, 'singleline_map_page_title')
  })

  test('should allow selecting operator company options', async ({ page }) => {
    await expect(page.getByRole('combobox', { name: 'מספר קו' })).not.toBeEditable()
    await selectOperator(page)
    await expect(page.getByLabel('חברה מפעילה')).toHaveValue('אודליה מוניות בעמ')
    await expect(page.getByRole('combobox', { name: 'מספר קו' })).toBeEditable()
  })

  test('clears the map and reloads routes after a backend switch', async ({ page }) => {
    await selectOperator(page)
    await fillLineNumber(page)
    await selectRoute(page)
    await expect(page.locator('#start-time-select')).toBeEditable({ timeout: 10000 })
    await selectStartTime(page)
    await expect(page.locator(BUS_MARKER_SELECTOR).first()).toBeVisible()

    await page.route('**/alternate-stride/**', (route) => route.fulfill({ json: [] }))
    await page.evaluate(() => {
      localStorage.setItem('strideBackend', 'postgres')
      localStorage.setItem('strideLiteApiBasePath', location.origin + '/alternate-stride')
      window.dispatchEvent(new StorageEvent('storage', { key: 'strideLiteApiBasePath' }))
    })

    const routesResponse = page.waitForResponse(/\/alternate-stride\/gtfs_routes\/list\?/, { timeout: 10000 })
    await page
      .locator('select')
      .filter({ has: page.getByRole('option', { name: 'ClickHouse' }) })
      .selectOption('clickhouse')
    await routesResponse
    await expect(page.locator(BUS_MARKER_SELECTOR)).toHaveCount(0)
    await expect(page.locator('#start-time-select')).toHaveValue('')
  })

  test('should show and enable "choose route" dropdown after selecting line', async ({ page }) => {
    await selectOperator(page)
    await expect(page.locator('#route-select')).not.toBeEditable()
    await fillLineNumber(page)
    await expect(page.locator('#route-select')).toBeEditable()
  })

  test('should hide "choose route" dropdown after removing line', async ({ page }) => {
    await selectOperator(page)
    await expect(page.locator('#route-select')).not.toBeEditable()
    await fillLineNumber(page)
    await expect(page.locator('#route-select')).toBeEditable()
    await clearInputField(page.getByRole('combobox', { name: 'מספר קו' }))
    await expect(page.locator('#route-select')).not.toBeEditable()
  })

  test('should allow selecting "choose route" options', async ({ page }) => {
    await selectOperator(page)
    await fillLineNumber(page)
    await expect(page.locator('#route-select')).toBeEditable()
    await selectRoute(page)
    await expect(page.getByLabel(/בחירת מסלול נסיעה/)).toHaveValue(/תחנת מוניות תל אביב הכובשים/)

    await test.step('Verify bus stop marker is in the page', async () => {
      await expect(page.locator(STATION_MARKER_SELECTOR)).toHaveCount(2, { timeout: 10000 })
    })
  })

  // Asserts on the computed style, not the markup: `style-src` in csp.ts omits 'unsafe-inline',
  // so expressing the turn as a style attribute would leave every arrow pointing north while the
  // DOM still read correct.
  test('should point each ping arrow along the vehicle bearing', async ({ page }) => {
    await selectOperator(page)
    await fillLineNumber(page)
    await selectRoute(page)
    await selectStartTime(page)

    const arrows = page.locator('.vehicle-bearing-marker > svg > path')
    await expect(async () => {
      expect(await arrows.count()).toBeGreaterThan(5)
    }).toPass({ timeout: 10000 })

    const rotations = await arrows.evaluateAll((paths) =>
      paths.map((path) => getComputedStyle(path).transform),
    )
    expect(rotations).not.toContain('none')
    expect(new Set(rotations).size).toBeGreaterThan(1)
  })

  test('should show tooltip after clicking on map point in single line map', async ({ page }) => {
    await test.step('Fill line info', async () => {
      await selectOperator(page)
      await fillLineNumber(page)
      await selectRoute(page)
      await expect(page.locator(STATION_MARKER_SELECTOR)).toHaveCount(2, { timeout: 10000 })
      await selectStartTime(page)
      await expect(async () => {
        const count = await page.locator(BUS_MARKER_SELECTOR).count()
        expect(count).toBeGreaterThan(20)
      }).toPass({ timeout: 10000 })
    })

    await test.step('Click on bus button', async () => {
      await waitForMapIdle(page)
      const marker = page.locator(BUS_MARKER_SELECTOR).nth(2)
      // Center the marker first: markers are focused on mousedown (tabindex),
      // and Chromium auto-scrolls the focused element toward the center - if
      // that scroll happens between press and release, the click is lost.
      await marker.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await marker.click({ force: true })
      await expect(page.locator('.leaflet-popup-content-wrapper')).toBeAttached({ timeout: 10000 })
      await waitForSkeletonsToHide(page)
    })

    await test.step('Click inside the tooltip', async () => {
      await page.getByRole('button', { name: 'הצג מידע לגיקים' }).click()
      await page.getByRole('button', { name: 'הסתר מידע לגיקים' }).click()
    })

    await test.step('Verify tooltip content and order', async () => {
      const expectedLabels = [
        'שם חברה מפעילה:',
        'מוצא:',
        'יעד:',
        'מהירות:',
        'זמן דגימה:',
        'לוחית רישוי:',
        'כיוון נסיעה:',
        'נ.צ.:',
      ]

      await expect(page.locator('div.content ul')).toBeVisible()

      const actualLabels = await page.$$eval('div.content ul li', (items) =>
        items
          .map((li) =>
            Array.from(li.childNodes)
              .filter((node) => node.nodeType === Node.TEXT_NODE)
              .map((node) => node.textContent?.trim() || '')
              .join('')
              .trim(),
          )
          .filter(Boolean),
      )

      expect(actualLabels).toEqual(expectedLabels)
    })
  })

  test('should show error or no options for invalid line number', async ({ page }) => {
    await selectOperator(page)
    await fillLineNumber(page, '9999')
    await expect(page.getByText('הקו לא נמצא')).toBeAttached()
  })

  test('Verify date_from parameter from - "Map by line"', ({ page }) => {
    verifyDateFromParameter(page)
  })

  // Anti-regression for the route-key + start-time refactor on
  // fix-line-profile-page-route-selection:
  //
  //   1. start-time options must come from a single /siri_rides/list query —
  //      the old code paged through /siri_vehicle_locations/list to discover
  //      departure times, which was slow and prone to truncation.
  //   2. once a start time is picked, /siri_vehicle_locations/list must be
  //      requested with order_by=recorded_at_time asc, because primary-key
  //      order in the DB is *not* time-ordered (commit d75e664) and the map
  //      polyline was previously zig-zagging.
  test('fills all input fields and fetches start-time options via a single SIRI rides query', async ({
    page,
  }) => {
    const requests: string[] = []
    page.on('request', (req) => {
      const url = req.url()
      if (/\/siri_(rides|vehicle_locations)\/list/.test(url)) requests.push(url)
    })

    await selectOperator(page)
    await fillLineNumber(page)
    await selectRoute(page)

    // The dropdown is enabled as soon as siri_rides/list resolves — if the old
    // useVehicleLocations path comes back, this would only flip after many
    // siri_vehicle_locations/list pages have loaded.
    await expect(page.locator('#start-time-select')).toBeEditable({ timeout: 10000 })

    const ridesCalls = requests.filter((u) => u.includes('/siri_rides/list'))
    const vehicleLocationsBefore = requests.filter((u) =>
      u.includes('/siri_vehicle_locations/list'),
    )
    expect(ridesCalls).toHaveLength(1)
    expect(vehicleLocationsBefore).toHaveLength(0)
    expect(ridesCalls[0]).toContain('order_by=scheduled_start_time')

    // Sanity check that the dropdown actually got populated.
    await page.getByLabel('בחירת שעת התחלה').click()
    const rideOptions = page.getByRole('listbox').getByRole('option')
    expect(await rideOptions.count()).toBeGreaterThan(0)

    const locationsResponse = page.waitForResponse((r) =>
      r.url().includes('/siri_vehicle_locations/list'),
    )
    await rideOptions.first().click()
    const response = await locationsResponse

    // Anti-regression: GPS pings must be ordered by recorded_at_time, not id.
    expect(response.url()).toContain('order_by=recorded_at_time')
  })
})
