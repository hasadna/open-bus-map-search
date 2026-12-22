import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import i18n from 'src/locale/allTranslations'
import type { BusRoute } from 'src/model/busRoute'
import { GLOBAL_SEARCH_DEFAULTS, GlobalSearchContext } from 'src/model/globalState'
import { civilDate } from 'src/model/time/civilDate'
import PartialRouteResultsPage from './index'
import type { ScanResults } from './scanPartialRoutes'

const { scan, getRoutes } = vi.hoisted(() => ({ scan: vi.fn(), getRoutes: vi.fn() }))
vi.mock('./scanPartialRoutes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./scanPartialRoutes')>()),
  scanPartialRoutes: scan,
}))
vi.mock('src/api/gtfsService', () => ({ getRoutesAsync: getRoutes }))
vi.mock('src/pages/components/OperatorSelector', () => ({ default: () => null }))
vi.mock('src/pages/components/LineSelector', () => ({ default: () => null }))
vi.mock('src/pages/components/RouteSelector', () => ({ default: () => null }))
vi.mock('src/pages/components/CivilDateSelector', () => ({ CivilDateSelector: () => null }))

const route: BusRoute = {
  date: new Date('2026-05-01'),
  key: '100-1-0',
  operatorId: '3',
  lineNumber: '1',
  fromName: 'A',
  toName: 'B',
  direction: '1',
  routeIds: [100],
  lineRef: 200,
  routeAlternative: '0',
  mkt: '100',
}
const boundaryCandidate = {
  observedStop: {
    sequence: 3,
    name: 'Test stop',
    loc: [32.1, 34.8] as [number, number],
    time: 0,
    departure: 0,
  },
  point: { loc: [32.1, 34.8] as [number, number], t: Date.parse('2026-05-01T06:01:00Z') },
  unobservedCount: 2,
  unobservedStops: [],
}
const results: ScanResults = {
  truncated: true,
  rows: [
    {
      key: 0,
      siriRideId: 1,
      vehicleRef: '12345',
      time: '09:00',
      result: {
        status: 'review',
        start: boundaryCandidate,
        context: {
          start: {
            candidate: boundaryCandidate,
            evidence: {
              status: 'supported',
              supportedBuckets: 3,
              totalBuckets: 3,
              snapshotHealth: {
                status: 'supported',
                healthyBuckets: 3,
                totalBuckets: 3,
                unavailable: false,
              },
            },
          },
          end: null,
        },
        end: null,
      },
    },
    {
      key: 1,
      siriRideId: 2,
      vehicleRef: '98765',
      time: '09:15',
      result: { status: 'insufficient', reason: 'gps' },
    },
    {
      key: 2,
      siriRideId: 3,
      vehicleRef: '30303',
      time: '09:30',
      result: { status: 'endpoints-observed' },
    },
    { key: 3, siriRideId: 4, vehicleRef: '99999', time: '09:45', result: { status: 'error' } },
  ],
}
const renderPage = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <GlobalSearchContext.Provider
        value={{
          search: {
            ...GLOBAL_SEARCH_DEFAULTS,
            date: civilDate('2026-05-01')!,
            operatorId: route.operatorId,
            lineNumber: route.lineNumber,
            routeKey: route.key,
          },
          setSearch: vi.fn(),
        }}>
        <MemoryRouter initialEntries={['/partial-route-results']}>
          <PartialRouteResultsPage />
        </MemoryRouter>
      </GlobalSearchContext.Provider>
    </QueryClientProvider>,
  )
beforeEach(() => {
  scan.mockReset()
  getRoutes.mockReset()
  getRoutes.mockResolvedValue([route])
  scan.mockResolvedValue(results)
})
describe('partial route results page', () => {
  it('only scans on explicit request, displays candidates and filters unknown/error rows without treating them as compliant', async () => {
    renderPage()
    const button = await screen.findByRole('button', { name: i18n.t('partial_results_scan') })
    await waitFor(() => expect(button).toBeEnabled())
    expect(scan).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(await screen.findByText('12345')).toBeInTheDocument()
    expect(
      screen.getByText(i18n.t('partial_route_snapshot_supported', { total: 3 }), { exact: false }),
    ).toBeInTheDocument()
    expect(screen.queryByText('98765')).not.toBeInTheDocument()
    expect(screen.getByText(i18n.t('partial_results_truncated', { limit: 40 }))).toBeInTheDocument()
    const link = screen.getByRole('link', { name: i18n.t('partial_results_open_slot') })
    expect(link).toHaveAttribute('href', expect.stringContaining('/single-line-map?'))
    expect(link.getAttribute('href')).toContain('rideTime=09%3A00')
    fireEvent.mouseDown(screen.getByRole('combobox', { name: i18n.t('partial_results_filter') }))
    fireEvent.click(
      await screen.findByRole('option', { name: i18n.t('partial_results_filter_all') }),
    )
    expect(await screen.findByText('98765')).toBeInTheDocument()
    expect(screen.getByText(i18n.t('partial_results_row_error'))).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(i18n.t('partial_results_search')), {
      target: { value: '98765' },
    })
    expect(screen.getByText('98765')).toBeInTheDocument()
    expect(screen.queryByText('12345')).not.toBeInTheDocument()
  })
  it('cancels via AbortSignal and does not show a successful result', async () => {
    scan.mockImplementation(
      (_scope, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
        ),
    )
    renderPage()
    const button = await screen.findByRole('button', { name: i18n.t('partial_results_scan') })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('partial_results_cancel') }))
    expect(await screen.findByText(i18n.t('partial_results_cancelled'))).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})
