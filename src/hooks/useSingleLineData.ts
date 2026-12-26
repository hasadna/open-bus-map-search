import { useQuery } from '@tanstack/react-query'
import { uniqBy } from 'es-toolkit/compat'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { SIRI_API } from 'src/api/apiConfig'
import { getRoutesAsync, getRoutesByLineRef, getStopsForRouteAsync } from 'src/api/gtfsService'
import { israelDayBounds, toIsraelTimezone } from 'src/dayjs'
import { BusRoute } from 'src/model/busRoute'
import { type CivilDate } from 'src/model/time/civilDate'
import {
  locationFixKey,
  type PositionGroup,
  ROUTE_COLORS,
  toPoint,
} from 'src/pages/components/map-related/map-types'
import { hasArchiveBoundaries } from 'src/pages/components/utils/gpsCoverage'
import { routeStartEnd, vehicleIDFormat } from 'src/pages/components/utils/rotueUtils'
import {
  normalizeStartTimeToken,
  parseStartTimeToken,
} from 'src/pages/components/utils/startTimeUtils'

const RIDE_LOCATION_LIMIT = 10000

interface UseSingleLineDataOptions {
  operatorId?: string
  lineNumber?: string
  date: CivilDate
  routeKey?: string | null
  rideTime?: string | null
  onRouteKeyChange?: (routeKey: string | null) => void
  onRideTimeChange?: (rideTime: string | null) => void
}

export const useSingleLineData = ({
  operatorId,
  lineNumber,
  date,
  routeKey,
  rideTime,
  onRouteKeyChange,
  onRideTimeChange,
}: UseSingleLineDataOptions) => {
  const [routes, setRoutes] = useState<BusRoute[] | undefined>()
  const [options, setOptions] = useState<{ value: string; label: string }[]>([])
  const [rideIdsByToken, setRideIdsByToken] = useState<Map<string, number[]>>(new Map())
  const [vehicleRefById, setVehicleRefById] = useState<Map<number, string>>(new Map())
  const [positionRefresh, setPositionRefresh] = useState(0)
  const refreshPositions = useCallback(() => {
    setLocationsAreLoading(true)
    setPositionRefresh((n) => n + 1)
  }, [])
  const [positionResult, setPositionResult] = useState<{ key: string; groups: PositionGroup[] }>()
  const [locationsAreLoading, setLocationsAreLoading] = useState(false)
  const [optionsAreLoading, setOptionsAreLoading] = useState(false)
  const [error, setError] = useState<string>()
  const startTime = useMemo(() => normalizeStartTimeToken(rideTime ?? undefined), [rideTime])

  const setStartTime = useCallback(
    (startTime?: string) => {
      onRideTimeChange?.(normalizeStartTimeToken(startTime) ?? null)
    },
    [onRideTimeChange],
  )

  const setRouteKey = useCallback(
    (key?: string) => {
      onRouteKeyChange?.(key ?? null)
    },
    [onRouteKeyChange],
  )

  useEffect(() => {
    if (!operatorId || !lineNumber) {
      setRoutes(undefined)
      setError(undefined)
      onRouteKeyChange?.(null)
      onRideTimeChange?.(null)
      return
    }

    const controller = new AbortController()

    getRoutesAsync(date, date, operatorId, lineNumber, controller.signal)
      .then((routes) => {
        setRoutes(routes)
        setError(undefined)
      })
      .catch((err: unknown) => {
        if ((err as { cause?: { name?: string } })?.cause?.name !== 'AbortError') {
          setRoutes(undefined)
          onRouteKeyChange?.(null)
          setError(err instanceof Error ? err.message : 'Failed to fetch routes')
        }
      })

    return () => {
      controller.abort()
    }
  }, [operatorId, lineNumber, date, onRouteKeyChange, onRideTimeChange])

  const selectedRoute = useMemo(() => {
    return routes?.find((route) => route.key === (routeKey ?? undefined))
  }, [routes, routeKey])

  const [dayStart, dayEnd] = useMemo(() => {
    const { start, end } = israelDayBounds(date)
    return [start, end]
  }, [date])

  const parsedStartTime = useMemo(() => parseStartTimeToken(startTime), [startTime])

  const selectedRideIdsKey = useMemo(
    () => (startTime ? (rideIdsByToken.get(startTime) ?? []).join(',') : ''),
    [startTime, rideIdsByToken],
  )

  // Fetch departure list for the dropdown, grouping double trips into one entry
  useEffect(() => {
    // Clear the previous day's ride mapping synchronously (before the async
    // refetch) so the pings effect below can't fire with stale, other-date
    // siri_ride ids while a ride-time token is still selected across a date change.
    setOptions([])
    setRideIdsByToken(new Map())
    setVehicleRefById(new Map())
    if (!selectedRoute?.lineRef) {
      setOptionsAreLoading(false)
      return
    }
    const controller = new AbortController()
    setOptionsAreLoading(true)
    SIRI_API.siriRidesListGet(
      {
        siriRouteLineRefs: selectedRoute?.lineRef?.toString(),
        siriRouteOperatorRefs: operatorId,
        scheduledStartTimeFrom: dayStart.toDate(),
        // ...To is inclusive server-side, so step back off the exclusive day end.
        scheduledStartTimeTo: dayEnd.subtract(1, 'millisecond').toDate(),
        orderBy: 'scheduled_start_time asc',
        limit: 500,
      },
      { signal: controller.signal },
    )
      .then((rides) => {
        const byTime = new Map<
          string,
          { id: number; vehicleRef: string; ride: (typeof rides)[0] }[]
        >()
        for (const ride of rides) {
          if (!ride.scheduledStartTime || !ride.vehicleRef || !ride.id) continue
          const key = toIsraelTimezone(ride.scheduledStartTime).format('HH:mm')
          if (!byTime.has(key)) byTime.set(key, [])
          byTime.get(key)!.push({ id: ride.id, vehicleRef: ride.vehicleRef, ride })
        }

        const idMap = new Map<string, number[]>()
        const vehMap = new Map<number, string>()
        const opts: { value: string; label: string }[] = []

        byTime.forEach((group, key) => {
          idMap.set(
            key,
            group.map((g) => g.id),
          )
          group.forEach((g) => vehMap.set(g.id, g.vehicleRef))
          const routeLongName = group[0].ride.gtfsRouteRouteLongName
          const [start, end] = routeLongName ? routeStartEnd(routeLongName) : []
          const routePart = routeLongName
            ? `${group[0].ride.gtfsRouteRouteShortName} - ${start} ⇄ ${end}`
            : undefined
          const label =
            group.length === 1
              ? routePart
                ? `${key} (${routePart})`
                : key
              : routePart
                ? `${key} (${routePart}, ${group.length} vehicles)`
                : `${key} (${group.length} vehicles)`
          opts.push({ value: key, label })
        })

        setOptions(opts)
        setRideIdsByToken(idMap)
        setVehicleRefById(vehMap)
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') console.error(err)
      })
      .finally(() => {
        if (!controller.signal.aborted) setOptionsAreLoading(false)
      })
    return () => controller.abort()
  }, [selectedRoute?.lineRef, operatorId, dayStart, dayEnd])

  const positionKey = `${date}:${operatorId}:${lineNumber}:${routeKey}:${startTime}:${selectedRideIdsKey}`
  const positionGroups = useMemo(
    () => (positionResult?.key === positionKey ? positionResult.groups : []),
    [positionKey, positionResult],
  )

  // Fetch location pings for the selected ride(s), one group per vehicle
  useEffect(() => {
    const rideIds = selectedRideIdsKey ? selectedRideIdsKey.split(',').map(Number) : []
    if (!rideIds.length) {
      setPositionResult(undefined)
      setLocationsAreLoading(false)
      return
    }
    const controller = new AbortController()
    setLocationsAreLoading(true)
    Promise.all(
      rideIds.map((rideId, idx) =>
        SIRI_API.siriVehicleLocationsListGet(
          {
            siriRidesIds: rideId.toString(),
            // siri_vehicle_location is sorted by time on the backend, so without a window a
            // single ride is looked for across the whole history. A day either side keeps
            // rides that cross midnight and late readings.
            recordedAtTimeFrom: dayStart.subtract(1, 'day').toDate(),
            recordedAtTimeTo: dayEnd.add(1, 'day').toDate(),
            // Israel bounding box — drops null/zero-coordinate and stray pings at the API level
            latGreaterOrEqual: 29.0,
            latLowerOrEqual: 33.5,
            lonGreaterOrEqual: 34.0,
            lonLowerOrEqual: 36.3,
            orderBy: 'recorded_at_time asc',
            limit: RIDE_LOCATION_LIMIT,
            getCount: false,
          },
          { signal: controller.signal },
        ).then((data) => ({
          color: ROUTE_COLORS[idx % ROUTE_COLORS.length],
          label: vehicleIDFormat(vehicleRefById.get(rideId)) ?? String(idx + 1),
          vehicleRef: vehicleRefById.get(rideId),
          positions: uniqBy(data, locationFixKey).map(toPoint),
          rideArchiveComplete: hasArchiveBoundaries(data, rideId, RIDE_LOCATION_LIMIT),
        })),
      ),
    )
      .then((groups) => {
        if (!controller.signal.aborted) setPositionResult({ key: positionKey, groups })
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setPositionResult(undefined)
          console.error(err)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLocationsAreLoading(false)
      })
    return () => controller.abort()
  }, [selectedRideIdsKey, vehicleRefById, dayStart, dayEnd, positionKey, positionRefresh])

  // Fetch planned stops for the black polyline
  const stopsQuery = useQuery({
    queryFn: async () => {
      const scheduledTime = parsedStartTime?.scheduledTime
      const scheduledLine = parsedStartTime?.lineRef
      const [hour, minute] = scheduledTime ? scheduledTime.split(':').map(Number) : [0, 0]
      const rideStartTime = dayStart.hour(hour).minute(minute).second(0).millisecond(0)
      let routeIds: number[] | undefined
      if (selectedRoute?.routeIds && selectedRoute.routeIds.length > 0) {
        routeIds = selectedRoute.routeIds
      } else if (scheduledLine && operatorId) {
        routeIds = (await getRoutesByLineRef(operatorId, scheduledLine, date)).map(
          (route) => route.id,
        )
      }
      if (!routeIds || routeIds.length === 0) return []
      return await getStopsForRouteAsync(routeIds, rideStartTime)
    },
    // Key on the resolved route ids (not the date-stable lineRef): during a date
    // change the previous date's route is briefly still selected, and fetching
    // stops for it can yield an empty list. Keying on routeIds makes the query
    // refetch once selectedRoute corrects to the new date's route, instead of
    // caching that stale empty result under an unchanged key.
    queryKey: [
      'stops',
      selectedRoute?.routeIds?.join(','),
      dayStart.valueOf(),
      parsedStartTime?.scheduledTime,
    ],
    enabled: !!(selectedRoute?.routeIds?.length || parsedStartTime?.lineRef),
  })

  return {
    positionGroups,
    refreshPositions,
    plannedRouteStops: stopsQuery.data ?? [],
    options,
    startTime,
    locationsAreLoading,
    optionsAreLoading,
    routes,
    routeKey: routeKey ?? undefined,
    error,
    setStartTime,
    setRouteKey,
  }
}
