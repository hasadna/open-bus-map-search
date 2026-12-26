import {
  Alert,
  Button,
  Card,
  Grid,
  LinearProgress,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { getRoutesAsync } from 'src/api/gtfsService'
import { toIsraelTimezone } from 'src/dayjs'
import { useGlobalSearch } from 'src/hooks/useGlobalSearch'
import { type CivilDate, todayCivilDate } from 'src/model/time/civilDate'
import { CivilDateSelector } from 'src/pages/components/CivilDateSelector'
import LineSelector from 'src/pages/components/LineSelector'
import OperatorSelector from 'src/pages/components/OperatorSelector'
import { PageContainer } from 'src/pages/components/PageContainer'
import RouteSelector from 'src/pages/components/RouteSelector'
import {
  RIDE_SCAN_LIMIT,
  SCAN_HOURS,
  scanPartialRoutes,
  type ScanProgress,
  type ScanResults,
  type ScanRow,
  type ScanScope,
} from './scanPartialRoutes'

type Filter = 'review' | 'all' | 'insufficient' | 'endpoints-observed' | 'error' | 'start' | 'end'
const SIDES = ['start', 'end'] as const
const FILTERS: Filter[] = [
  'review',
  'start',
  'end',
  'insufficient',
  'endpoints-observed',
  'error',
  'all',
]
const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`
const displayWindow = (hour: number) => `${hourText(hour)}–${hourText(hour + 4)}`

export function matchesFilter(row: ScanRow, filter: Filter) {
  if (filter === 'all') return true
  if (filter === 'start' || filter === 'end')
    return row.result.status === 'review' && row.result[filter] !== null
  return row.result.status === filter
}

function ResultTable({ result, scope }: { result: ScanResults; scope: ScanScope }) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<Filter>('review')
  const [query, setQuery] = useState('')
  const visible = result.rows.filter(
    (row) =>
      matchesFilter(row, filter) &&
      [
        row.time,
        row.vehicleRef,
        row.siriRideId,
        ...('context' in row.result
          ? [
              row.result.context.start?.candidate.observedStop.name,
              row.result.context.end?.candidate.observedStop.name,
            ]
          : []),
      ].some((value) =>
        String(value ?? '')
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      ),
  )
  const counts = {
    candidates: result.rows.filter((row) => row.result.status === 'review').length,
    endpoints: result.rows.filter((row) => row.result.status === 'endpoints-observed').length,
    unknown: result.rows.filter((row) => row.result.status === 'insufficient').length,
    errors: result.rows.filter((row) => row.result.status === 'error').length,
  }
  return (
    <Stack spacing={2}>
      <Typography variant="subtitle2">
        <bdi>
          {scope.date} · {displayWindow(scope.hour)} · {scope.route.lineNumber} ·{' '}
          {scope.route.fromName} → {scope.route.toName}
        </bdi>
      </Typography>
      <Typography variant="body1">
        {t('partial_results_summary', { total: result.rows.length, ...counts })}
      </Typography>
      {result.truncated && (
        <Alert severity="warning">
          {t('partial_results_truncated', { limit: RIDE_SCAN_LIMIT })}
        </Alert>
      )}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          select
          fullWidth
          label={t('partial_results_filter')}
          value={filter}
          onChange={(e) => setFilter(e.target.value as Filter)}>
          {FILTERS.map((item) => (
            <MenuItem key={item} value={item}>
              {t(`partial_results_filter_${item}`)}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          fullWidth
          label={t('partial_results_search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </Stack>
      {visible.length === 0 ? (
        <Alert severity="info">{t('partial_results_empty')}</Alert>
      ) : (
        <TableContainer component={Card}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t('partial_results_time')}</TableCell>
                <TableCell>{t('vehicle_ref')}</TableCell>
                <TableCell>{t('partial_results_status')}</TableCell>
                <TableCell>{t('partial_results_evidence')}</TableCell>
                <TableCell>{t('partial_results_open_slot')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {visible.map((row) => {
                const r = row.result
                const status =
                  r.status === 'insufficient'
                    ? t(`partial_route_insufficient_${r.reason}`)
                    : r.status === 'error'
                      ? t('partial_results_row_error')
                      : r.status === 'endpoints-observed'
                        ? t('partial_route_endpoints_observed')
                        : t('partial_results_filter_review')
                const candidateDetails =
                  'context' in r
                    ? SIDES.flatMap((side) => {
                        const boundary = r.context[side]
                        return boundary
                          ? [
                              <div key={side}>
                                <strong>
                                  {boundary.evidence.status === 'supported'
                                    ? t(`partial_route_${side}_candidate`)
                                    : t(`partial_route_${side}_uncertain`)}
                                </strong>
                                <br />
                                {t('partial_route_candidate_details', {
                                  stop: boundary.candidate.observedStop.name,
                                  count: boundary.candidate.unobservedCount,
                                  time: toIsraelTimezone(boundary.candidate.point.t).format(
                                    'HH:mm:ss',
                                  ),
                                })}
                                <br />
                                {boundary.evidence.budgetExhausted
                                  ? t('partial_route_peer_budget_exhausted')
                                  : t(
                                      `partial_route_peer_${boundary.evidence.peerStatus ?? boundary.evidence.status}`,
                                      {
                                        covered: boundary.evidence.supportedBuckets,
                                        total: boundary.evidence.totalBuckets,
                                      },
                                    )}
                                {boundary.evidence.snapshotHealth && (
                                  <>
                                    <br />
                                    {t(
                                      `partial_route_snapshot_${boundary.evidence.snapshotHealth.status}`,
                                      {
                                        covered: boundary.evidence.snapshotHealth.healthyBuckets,
                                        total: boundary.evidence.snapshotHealth.totalBuckets,
                                      },
                                    )}
                                  </>
                                )}
                              </div>,
                            ]
                          : []
                      })
                    : null
                return (
                  <TableRow key={row.key}>
                    <TableCell>
                      <bdi>{row.time ?? '—'}</bdi>
                    </TableCell>
                    <TableCell>
                      <bdi>{row.vehicleRef ?? '—'}</bdi>
                    </TableCell>
                    <TableCell>{status}</TableCell>
                    <TableCell>{candidateDetails}</TableCell>
                    <TableCell>
                      {'context' in r && row.time && (
                        <Button
                          component={Link}
                          to={`/single-line-map?${new URLSearchParams({ date: scope.date, operatorId: scope.route.operatorId, lineNumber: scope.route.lineNumber, routeKey: scope.route.key, rideTime: row.time })}`}
                          reloadDocument>
                          {t('partial_results_open_slot')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Stack>
  )
}

export default function PartialRouteResultsPage() {
  const { t } = useTranslation()
  const { search, setSearch, updateSearch } = useGlobalSearch()
  const { date, operatorId, lineNumber, routeKey } = search
  const [hour, setHour] = useState<ScanScope['hour']>(8)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<ScanProgress>()
  const [error, setError] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const [result, setResult] = useState<{ data: ScanResults; scope: ScanScope }>()
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      const current = controllerRef.current
      controllerRef.current = null
      current?.abort()
    },
    [],
  )
  const routesQuery = useQuery({
    queryKey: ['partial-results-routes', date, operatorId, lineNumber],
    queryFn: ({ signal }) =>
      getRoutesAsync(date, date, operatorId ?? undefined, lineNumber ?? undefined, signal),
    enabled: !!operatorId && !!lineNumber,
  })
  const routes = routesQuery.isPlaceholderData ? [] : (routesQuery.data ?? [])
  const selectedRoute = routes.find((route) => route.key === routeKey)
  const routeReady =
    routesQuery.isSuccess && !routesQuery.isFetching && !routesQuery.isPlaceholderData
  useEffect(() => {
    if (!routeReady || !operatorId || !lineNumber || !routeKey || selectedRoute) return
    setSearch((current) =>
      current.date === date &&
      current.operatorId === operatorId &&
      current.lineNumber === lineNumber &&
      current.routeKey === routeKey
        ? { ...current, routeKey: null, rideTime: null }
        : current,
    )
  }, [date, operatorId, lineNumber, routeKey, selectedRoute, routeReady, setSearch])
  const clear = () => {
    setResult(undefined)
    setError(false)
    setCancelled(false)
    setProgress(undefined)
  }
  const updateDate = (next: CivilDate | null) => {
    if (next && next !== date) {
      clear()
      updateSearch({ date: next, rideTime: null })
    }
  }
  async function startScan() {
    if (
      !selectedRoute ||
      !routeReady ||
      running ||
      controllerRef.current ||
      date >= todayCivilDate()
    )
      return
    const scope = { date, route: selectedRoute, hour }
    const controller = new AbortController()
    controllerRef.current = controller
    clear()
    setRunning(true)
    try {
      const data = await scanPartialRoutes(scope, controller.signal, setProgress)
      if (!controller.signal.aborted) setResult({ data, scope })
    } catch {
      if (!controller.signal.aborted) setError(true)
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        setRunning(false)
        if (controller.signal.aborted) setCancelled(true)
      }
    }
  }
  return (
    <PageContainer>
      <Stack spacing={2}>
        <Typography className="page-title" variant="h4">
          {t('partial_results_title')}
        </Typography>
        <Alert severity="info">
          {t('partial_results_description', { limit: RIDE_SCAN_LIMIT })}
        </Alert>
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, sm: 6 }}>
            <CivilDateSelector
              value={date}
              maxDate={todayCivilDate()}
              disabled={running}
              onChange={updateDate}
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6 }}>
            <OperatorSelector
              operatorId={operatorId ?? undefined}
              setOperatorId={(id) => {
                clear()
                updateSearch({
                  operatorId: id || null,
                  lineNumber: null,
                  routeKey: null,
                  rideTime: null,
                })
              }}
              disabled={running}
              excludeIsraelRailways
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6 }}>
            <LineSelector
              key={operatorId}
              operatorId={operatorId ?? undefined}
              lineNumber={lineNumber ?? undefined}
              date={date}
              disabled={running || !operatorId}
              setLineNumber={(line) => {
                clear()
                updateSearch({ lineNumber: line || null, routeKey: null, rideTime: null })
              }}
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6 }}>
            <RouteSelector
              routes={routes}
              routeKey={routeKey ?? undefined}
              disabled={running || !lineNumber || !routeReady}
              setRouteKey={(key) => {
                clear()
                updateSearch({ routeKey: key ?? null, rideTime: null })
              }}
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6 }}>
            <TextField
              select
              fullWidth
              label={t('partial_results_window')}
              value={hour}
              onChange={(e) => {
                clear()
                setHour(Number(e.target.value) as ScanScope['hour'])
              }}
              disabled={running}>
              {SCAN_HOURS.map((h) => (
                <MenuItem key={h} value={h}>
                  <bdi>{displayWindow(h)}</bdi>
                </MenuItem>
              ))}
            </TextField>
          </Grid>
        </Grid>
        {routesQuery.isError && <Alert severity="warning">{t('partial_results_scan_error')}</Alert>}
        {date >= todayCivilDate() && (
          <Alert severity="info">{t('partial_results_past_date')}</Alert>
        )}
        <Stack direction="row" spacing={1}>
          <Button
            variant="contained"
            disabled={!selectedRoute || !routeReady || running || date >= todayCivilDate()}
            onClick={() => void startScan()}>
            {t('partial_results_scan')}
          </Button>
          {running && (
            <Button onClick={() => controllerRef.current?.abort()}>
              {t('partial_results_cancel')}
            </Button>
          )}
        </Stack>
        {running && (
          <Stack spacing={1} role="status">
            <LinearProgress
              variant={progress ? 'determinate' : 'indeterminate'}
              value={progress ? (progress.checked / Math.max(1, progress.total)) * 100 : undefined}
            />
            <Typography>
              {progress
                ? t('partial_results_progress', {
                    checked: progress.checked,
                    total: progress.total,
                  })
                : t('partial_results_loading')}
            </Typography>
          </Stack>
        )}
        {error && <Alert severity="warning">{t('partial_results_scan_error')}</Alert>}
        {cancelled && <Alert severity="info">{t('partial_results_cancelled')}</Alert>}
        {result && <ResultTable result={result.data} scope={result.scope} />}
      </Stack>
    </PageContainer>
  )
}
