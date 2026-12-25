import { Alert, Button, Card, Stack, Typography } from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GTFS_API } from 'src/api/apiConfig'
import { isStrideLiteSelected, strideLiteApiBasePath } from 'src/api/strideLite'
import { toIsraelTimezone } from 'src/dayjs'
import type { CivilDate } from 'src/model/time/civilDate'
import type { PositionGroup } from 'src/pages/components/map-related/map-types'
import { detectPartialRoute, END_GRACE_MS, exactGtfsRideId } from './partialRouteDetection'
import {
  journeyLinkDate,
  newestSeenSnapshotForLinking,
  unlinkedAssociation,
  unlinkedReason,
} from './partialRouteLinkStatus'
import {
  boundedPeerFetcher,
  type FetchContextRows,
  screenPeerContext,
} from './partialRoutePeerContext'

const STOP_LIMIT = 1000
const SIDES = ['start', 'end'] as const

interface PartialRoutePanelProps {
  positionGroups: PositionGroup[]
  routeIds: number[]
  date: CivilDate
  scheduledTime: string
  positionsRefreshing?: boolean
  onRefreshPositions?: () => void
  onFocusPing?: (location: [number, number]) => void
}

function RideReview({
  group,
  routeIds,
  date,
  scheduledTime,
  onFocusPing,
  onRefreshPositions,
  positionsRefreshing,
  fetchContext,
}: Omit<PartialRoutePanelProps, 'positionGroups'> & {
  group: PositionGroup
  fetchContext: FetchContextRows
}) {
  const { t } = useTranslation()
  const [now, setNow] = useState(Date.now)
  const rideId = exactGtfsRideId(group.positions)
  const matchingSelection = group.positions.every((position) => {
    const scheduled = position.point?.siriRideScheduledStartTime
    return (
      scheduled != null &&
      toIsraelTimezone(scheduled).format('YYYY-MM-DD') === date &&
      toIsraelTimezone(scheduled).format('HH:mm') === scheduledTime
    )
  })
  const unlinked = unlinkedAssociation(group.positions)
  const basePath = strideLiteApiBasePath()
  const shouldCheckLink =
    matchingSelection &&
    !!unlinked &&
    !!journeyLinkDate(unlinked.journeyRef) &&
    isStrideLiteSelected()
  const linkStatusQuery = useQuery({
    queryKey: ['partial-route-link-watermark', basePath],
    enabled: shouldCheckLink,
    staleTime: 30_000,
    retry: false,
    queryFn: ({ signal }) => newestSeenSnapshotForLinking(signal, basePath),
  })
  const { data, isPending, isError } = useQuery({
    queryKey: ['partial-route-plan', rideId],
    enabled: rideId !== undefined && matchingSelection && group.rideArchiveComplete === true,
    queryFn: ({ signal }) =>
      GTFS_API.gtfsRideStopsListGet(
        {
          gtfsRideIds: String(rideId),
          getCount: false,
          limit: STOP_LIMIT,
        },
        { signal },
      ),
  })

  const plan =
    data &&
    data.length < STOP_LIMIT &&
    data.every(
      (row) =>
        row.gtfsRideGtfsRouteId !== undefined &&
        routeIds.includes(row.gtfsRideGtfsRouteId) &&
        row.gtfsRideStartTime != null &&
        // The upstream link may be a +/-5 minute heuristic. Only assess the
        // linked trip when its scheduled departure also equals the SIRI one.
        group.positions.every(
          (position) =>
            position.point?.siriRideScheduledStartTime != null &&
            new Date(position.point.siriRideScheduledStartTime).getTime() ===
              new Date(row.gtfsRideStartTime!).getTime(),
        ),
    )
      ? data
      : []
  const rawResult = detectPartialRoute(group, plan, now)
  // Recheck only at the detector's actual grace deadline; a refreshed trace
  // may extend the deadline. Hide stale positions while the parent reloads.
  const graceDeadline =
    Math.max(
      ...plan.map((row) => new Date(row.gtfsRideEndTime!).getTime()),
      ...group.positions.map((position) => position.recordedAtTime ?? Infinity),
    ) + END_GRACE_MS
  useEffect(() => {
    if (
      rawResult.status !== 'insufficient' ||
      rawResult.reason !== 'unfinished' ||
      !Number.isFinite(graceDeadline)
    )
      return
    const timeout = setTimeout(
      () => {
        onRefreshPositions?.()
        setNow(Date.now())
      },
      Math.max(0, graceDeadline - Date.now()),
    )
    return () => clearTimeout(timeout)
  }, [
    rawResult.status,
    rawResult.status === 'insufficient' ? rawResult.reason : undefined,
    graceDeadline,
    onRefreshPositions,
  ])
  const contextQuery = useQuery({
    queryKey: [
      'partial-route-peer-context',
      basePath,
      group.positions[0]?.point?.siriRideId,
      rawResult,
    ],
    enabled: !positionsRefreshing && matchingSelection && rawResult.status === 'review',
    retry: false,
    queryFn: ({ signal }) => screenPeerContext(group, rawResult, fetchContext, signal),
  })
  let content
  if (positionsRefreshing) {
    content = <Typography variant="body2">{t('partial_route_loading')}</Typography>
  } else if (!matchingSelection || rideId === undefined) {
    if (shouldCheckLink && linkStatusQuery.isPending) {
      content = <Typography variant="body2">{t('partial_route_link_loading')}</Typography>
    } else {
      const reason =
        matchingSelection && unlinked
          ? unlinkedReason(unlinked.journeyRef, shouldCheckLink ? linkStatusQuery.data : null)
          : 'plan'
      content = <Alert severity="info">{t(`partial_route_insufficient_${reason}`)}</Alert>
    }
  } else if (!group.rideArchiveComplete) {
    content = <Alert severity="info">{t('partial_route_insufficient_gps')}</Alert>
  } else if (isPending) {
    content = <Typography variant="body2">{t('partial_route_loading')}</Typography>
  } else if (isError || !data) {
    content = <Alert severity="warning">{t('partial_route_unavailable')}</Alert>
  } else if (rawResult.status === 'review' && contextQuery.isPending) {
    content = <Typography variant="body2">{t('partial_route_peer_loading')}</Typography>
  } else if (rawResult.status === 'review' && !contextQuery.data) {
    content = <Alert severity="info">{t('partial_route_insufficient_peer-context')}</Alert>
  } else {
    const result = rawResult.status === 'review' ? contextQuery.data! : rawResult
    if (result.status === 'insufficient' && !('context' in result)) {
      content = <Alert severity="info">{t(`partial_route_insufficient_${result.reason}`)}</Alert>
    } else if (result.status === 'endpoints-observed') {
      content = <Alert severity="info">{t('partial_route_endpoints_observed')}</Alert>
    } else if ('context' in result) {
      content = (
        <Stack spacing={1}>
          {SIDES.map((side) => {
            const boundary = result.context[side]
            if (!boundary) return null
            const { candidate, evidence } = boundary
            return (
              <Alert
                key={side}
                severity={evidence.status === 'supported' ? 'warning' : 'info'}
                action={
                  onFocusPing && (
                    <Button
                      color="inherit"
                      size="small"
                      onClick={() => onFocusPing(candidate.point.loc)}>
                      {t('partial_route_show_on_map')}
                    </Button>
                  )
                }>
                <Typography variant="subtitle2">
                  {evidence.status === 'supported'
                    ? t(`partial_route_${side}_candidate`)
                    : t(`partial_route_${side}_uncertain`)}
                </Typography>
                <Typography variant="body2">
                  {evidence.budgetExhausted
                    ? t('partial_route_peer_budget_exhausted')
                    : t(`partial_route_peer_${evidence.peerStatus ?? evidence.status}`, {
                        covered: evidence.supportedBuckets,
                        total: evidence.totalBuckets,
                      })}
                </Typography>
                {evidence.snapshotHealth && (
                  <Typography variant="body2">
                    {t(`partial_route_snapshot_${evidence.snapshotHealth.status}`, {
                      covered: evidence.snapshotHealth.healthyBuckets,
                      total: evidence.snapshotHealth.totalBuckets,
                    })}
                  </Typography>
                )}
                {t('partial_route_candidate_details', {
                  stop: candidate.observedStop.name,
                  count: candidate.unobservedCount,
                  time: toIsraelTimezone(candidate.point.t).format('HH:mm:ss'),
                })}
              </Alert>
            )
          })}
        </Stack>
      )
    }
  }
  return (
    <Card variant="outlined" sx={{ p: 2 }}>
      <Typography variant="subtitle2" sx={{ mb: 1 }}>
        {t('vehicle_ref')} <bdi>{group.label ?? group.vehicleRef}</bdi>
      </Typography>
      {content}
    </Card>
  )
}

/** Experimental per-ride review; never uses the representative planned polyline. */
export function PartialRoutePanel({ positionGroups, ...props }: PartialRoutePanelProps) {
  const { t } = useTranslation()
  const selection = [
    props.date,
    props.scheduledTime,
    props.routeIds.join(','),
    strideLiteApiBasePath(),
  ].join(':')
  const pool = useMemo(() => {
    const controller = new AbortController()
    return { controller, fetch: boundedPeerFetcher(controller.signal), active: 0 }
  }, [selection])
  // Deferred cleanup permits React StrictMode's immediate setup replay.
  useEffect(() => {
    pool.active++
    return () => {
      pool.active--
      queueMicrotask(() => {
        if (pool.active === 0) pool.controller.abort()
      })
    }
  }, [pool])
  if (!positionGroups.length || !props.routeIds.length) return null
  return (
    <Card variant="outlined" sx={{ mt: 2, p: 2 }}>
      <Stack spacing={1}>
        <Typography variant="h6">{t('partial_route_title')}</Typography>
        <Typography variant="body2" color="text.secondary">
          {t('partial_route_description')}
        </Typography>
        {positionGroups.map((group, i) => (
          <RideReview
            key={group.positions[0]?.point?.siriRideId ?? i}
            group={group}
            fetchContext={pool.fetch}
            {...props}
          />
        ))}
      </Stack>
    </Card>
  )
}
