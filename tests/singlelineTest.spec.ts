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

  for (const scenario of ['healthy', 'degraded'] as const) {
    test(`reviews partial-route candidates from the exact planned ride, GPS and ${scenario} snapshot context`, async ({
      page,
    }) => {
      // Entirely synthetic GPS/plan/context for the selected ride; the remaining
      // selector endpoints continue to use the recorded HAR. Do not assert a violation.
      const rideId = 999001
      const siriRideId = 62029001
      const operatorRef = 97
      const lineRef = 28099
      const start = Date.parse('2024-02-12T02:30:00Z')
      const minute = 60_000
      const time = (index: number) => new Date(start + index * minute).toISOString()
      const plan = Array.from({ length: 8 }, (_, index) => ({
        gtfs_ride_id: rideId,
        gtfs_ride__gtfs_route_id: 4339841,
        gtfs_ride__start_time: time(0),
        gtfs_ride__end_time: time(7),
        stop_sequence: index + 1,
        gtfs_stop__name: `תחנה ${index + 1}`,
        gtfs_stop__lat: 32.05 + index * 0.004,
        gtfs_stop__lon: 34.81,
        arrival_time: time(index),
        departure_time: time(index),
      }))
      const peerQueries: number[] = []
      const snapshotQueries: string[] = []
      await page.route(/gtfs_ride_stops\/list/, async (route) => {
        const url = new URL(route.request().url())
        if (url.searchParams.get('gtfs_ride_ids') === String(rideId)) {
          await route.fulfill({ json: plan })
        } else {
          await route.fallback()
        }
      })
      // Routes run newest-first: handle the exact ride and context queries
      // separately, falling back to the existing HAR for unrelated requests.
      await page.route(/siri_vehicle_locations\/list/, async (route) => {
        const params = new URL(route.request().url()).searchParams
        if (params.get('siri_rides__ids') === String(siriRideId)) {
          await route.fulfill({
            json: [2, 3, 4, 5].map((index) => ({
              id: 100 + index,
              recorded_at_time: time(index),
              lat: 32.05 + index * 0.004,
              lon: 34.81,
              velocity: 30,
              siri_route__line_ref: lineRef,
              siri_route__operator_ref: operatorRef,
              siri_ride__id: siriRideId,
              siri_ride__scheduled_start_time: time(0),
              siri_ride__vehicle_ref: '7489226',
              siri_ride__gtfs_ride_id: rideId,
              siri_ride__first_vehicle_location_id: 102,
              siri_ride__last_vehicle_location_id: 105,
            })),
          })
          return
        }
        const from = Date.parse(params.get('recorded_at_time_from') ?? '')
        const to = Date.parse(params.get('recorded_at_time_to') ?? '')
        if (
          params.get('siri_routes__operator_ref') !== String(operatorRef) ||
          params.get('limit') !== '3000' ||
          !Number.isFinite(from) ||
          to - from !== 5 * minute - 1 ||
          ![
            'lat__greater_or_equal',
            'lat__lower_or_equal',
            'lon__greater_or_equal',
            'lon__lower_or_equal',
          ].every((param) => params.has(param))
        ) {
          await route.fallback()
          return
        }
        peerQueries.push(from)
        // Two different moving vehicles/assignments, one on the selected
        // line and one on another line operated by the same operator.
        await route.fulfill({
          json: Array.from({ length: 5 }, (_, i) =>
            [0, 1, 2, 3].map((j) => ({
              id: 1000 + i * 4 + j,
              recorded_at_time: new Date(from + i * minute).toISOString(),
              lat: 32.05 + (j >= 2 ? 0.028 : 0) + (i % 2) * 0.001,
              lon: 34.81,
              siri_route__line_ref: lineRef + (j % 2),
              siri_route__operator_ref: operatorRef,
              siri_ride__id: siriRideId + j + 100,
              siri_ride__vehicle_ref: String(9991000 + j),
              siri_ride__gtfs_ride_id: rideId + j + 100,
            })),
          ).flat(),
        })
      })
      await page.route(/siri_snapshots\/list/, async (route) => {
        const params = new URL(route.request().url()).searchParams
        const prefix = params.get('snapshot_id_prefix')
        if (prefix !== '2024/02/12/02' || params.get('limit') !== '100') {
          await route.fallback()
          return
        }
        snapshotQueries.push(prefix)
        await route.fulfill({
          json: Array.from({ length: 60 }, (_, i) => ({
            id: i + 1,
            snapshot_id: `${prefix}/${String(i).padStart(2, '0')}`,
            etl_status: 'loaded',
            // Degrade the first missing start bucket only; the local peers
            // remain healthy, and the end boundary's context still passes.
            num_successful_parse_vehicle_locations:
              scenario === 'degraded' && i >= 25 && i < 30 ? 100 : 1000,
          })),
        })
      })

      await selectOperator(page)
      await fillLineNumber(page)
      await selectRoute(page)
      await selectStartTime(page)

      if (scenario === 'healthy') {
        await expect(page.getByText('חשד להתחלת נסיעה באמצע המסלול — דורש בדיקה')).toBeVisible()
        await expect(page.getByText(/ארכיון דיווחים ארצי: כל 4 מקטעי הזמן עברו/)).toBeVisible()
      } else {
        await expect(
          page.getByText('חשד להתחלה באמצע המסלול — בדיקת GPS לא חד-משמעית'),
        ).toBeVisible()
        await expect(page.getByText('חשד להתחלת נסיעה באמצע המסלול — דורש בדיקה')).toHaveCount(0)
        await expect(page.getByText(/ארכיון דיווחים ארצי: ייתכן אובדן נתונים רוחבי/)).toBeVisible()
      }
      await expect(page.getByText('חשד לקיצור מסלול — דורש בדיקה')).toBeVisible()
      await expect(
        page.getByText(/רכבים עצמאיים של אותו מפעיל באזור דיווחו על תנועה בכל 4/),
      ).toBeVisible()
      await expect(page.getByText(/ארכיון דיווחים ארצי: כל 3 מקטעי הזמן עברו/)).toBeVisible()
      await expect(page.getByText(/זו אינה קביעה של הפרה/)).toBeVisible()
      await expect(page.getByText(/דווח בקרבת תחנה 3/)).toBeVisible()
      await expect(page.getByText(/דווח בקרבת תחנה 6/)).toBeVisible()
      expect(peerQueries).toHaveLength(7)
      expect(snapshotQueries).toEqual(['2024/02/12/02'])
    })
  }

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
    expect(await page.getByRole('option').count()).toBeGreaterThan(0)

    const locationsResponse = page.waitForResponse((r) =>
      r.url().includes('/siri_vehicle_locations/list'),
    )
    await page.getByRole('option').first().click()
    const response = await locationsResponse

    // Anti-regression: GPS pings must be ordered by recorded_at_time, not id.
    expect(response.url()).toContain('order_by=recorded_at_time')
  })
})
