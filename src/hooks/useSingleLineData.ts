import { useQuery } from '@tanstack/react-query'
import { uniqBy } from 'es-toolkit/compat'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { SIRI_API } from 'src/api/apiConfig'
import { getRoutesAsync, getRoutesByLineRef, getStopsForRouteAsync } from 'src/api/gtfsService'
import { getSingleLineMapLocations } from 'src/api/singleLineMap'
import { strideApiBasePath, strideBackend } from 'src/api/strideLite'
import { israelDayBounds, toIsraelTimezone } from 'src/dayjs'
import { BusRoute } from 'src/model/busRoute'
import { type CivilDate } from 'src/model/time/civilDate'
import {
  locationFixKey,
  type PositionGroup,
  ROUTE_COLORS,
  toPoint,
} from 'src/pages/components/map-related/map-types'
import { routeStartEnd, vehicleIDFormat } from 'src/pages/components/utils/rotueUtils'
import {
  normalizeStartTimeToken,
  parseStartTimeToken,
} from 'src/pages/components/utils/startTimeUtils'

const rideCacheOptions = {
  staleTime: 5 * 60_000,
  gcTime: 15 * 60_000,
  refetchOnMount: true,
  meta: { memoryOnly: true },
}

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
  const searchKey = JSON.stringify([operatorId, lineNumber, date])
  const [routeResult, setRouteResult] = useState<{ searchKey: string; routes: BusRoute[] }>()
  const routes = routeResult?.searchKey === searchKey ? routeResult.routes : undefined
  const backend = strideBackend()
  const basePath = strideApiBasePath()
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
      setRouteResult(undefined)
      setError(undefined)
      onRouteKeyChange?.(null)
      onRideTimeChange?.(null)
      return
    }

    const controller = new AbortController()

    getRoutesAsync(date, date, operatorId, lineNumber, controller.signal)
      .then((routes) => {
        if (controller.signal.aborted) return
        setRouteResult({ searchKey, routes })
        setError(undefined)
      })
      .catch((err: unknown) => {
        if (
          !controller.signal.aborted &&
          (err as { cause?: { name?: string } })?.cause?.name !== 'AbortError'
        ) {
          setRouteResult(undefined)
          onRouteKeyChange?.(null)
          setError(err instanceof Error ? err.message : 'Failed to fetch routes')
        }
      })

    return () => {
      controller.abort()
    }
  }, [operatorId, lineNumber, date, searchKey, onRouteKeyChange, onRideTimeChange])

  const selectedRoute = useMemo(() => {
    return routes?.find((route) => route.key === (routeKey ?? undefined))
  }, [routes, routeKey])

  const [dayStart, dayEnd] = useMemo(() => {
    const { start, end } = israelDayBounds(date)
    return [start, end]
  }, [date])

  const parsedStartTime = useMemo(() => parseStartTimeToken(startTime), [startTime])

  const departures = useQuery({
    queryKey: [
      'single-line-departures',
      backend,
      basePath,
      selectedRoute?.lineRef,
      operatorId,
      date,
    ],
    enabled: !!selectedRoute?.lineRef,
    ...rideCacheOptions,
    queryFn: ({ signal }) =>
      SIRI_API.siriRidesListGet(
        {
          siriRouteLineRefs: selectedRoute?.lineRef?.toString(),
          siriRouteOperatorRefs: operatorId,
          scheduledStartTimeFrom: dayStart.toDate(),
          scheduledStartTimeTo: dayEnd.subtract(1, 'millisecond').toDate(),
          orderBy: 'scheduled_start_time asc',
          limit: 500,
        },
        { signal },
      ),
  })

  const ridesByTime = useMemo(() => {
    const groups = new Map<
      string,
      Map<
        string,
        {
          vehicleRef: string
          scheduledStartTime: Date
          durationMinutes?: number
          routeLongName?: string
          routeShortName?: string
        }
      >
    >()
    for (const ride of departures.data ?? []) {
      if (
        !ride.scheduledStartTime ||
        !Number.isFinite(+ride.scheduledStartTime) ||
        !ride.vehicleRef ||
        ride.id == null
      )
        continue
      const time = toIsraelTimezone(ride.scheduledStartTime).format('HH:mm')
      let group = groups.get(time)
      if (!group) {
        group = new Map()
        groups.set(time, group)
      }
      group.set(String(ride.id), {
        vehicleRef: ride.vehicleRef,
        scheduledStartTime: ride.scheduledStartTime,
        durationMinutes: ride.durationMinutes,
        routeLongName: ride.gtfsRouteRouteLongName,
        routeShortName: ride.gtfsRouteRouteShortName,
      })
    }
    return groups
  }, [departures.data])

  const options = useMemo(
    () =>
      Array.from(ridesByTime, ([time, group]) => {
        const first = group.values().next().value!
        const details: string[] = []
        if (first.routeLongName) {
          const [start, end] = routeStartEnd(first.routeLongName)
          details.push(`${first.routeShortName} - ${start} ⇄ ${end}`)
        }
        if (group.size > 1) details.push(`${group.size} vehicles`)
        return { value: time, label: details.length ? `${time} (${details.join(', ')})` : time }
      }),
    [ridesByTime],
  )

  const selectedRides = startTime ? ridesByTime.get(startTime) : undefined
  const rideIds = Array.from(selectedRides?.keys() ?? [])
  // Allow early and delayed departures and extend the window for longer rides.
  const hourMs = 3_600_000
  const selected = Array.from(selectedRides?.values() ?? [])
  const from = Math.min(...selected.map((ride) => +ride.scheduledStartTime - 2 * hourMs))
  const to = Math.max(
    ...selected.map(
      (ride) =>
        +ride.scheduledStartTime +
        Math.max(6 * hourMs, (ride.durationMinutes ?? 0) * 60_000 + 2 * hourMs),
    ),
  )
  const locations = useQuery({
    queryKey: ['single-line-locations', backend, basePath, rideIds, from, to],
    queryFn: ({ signal }) =>
      getSingleLineMapLocations(backend, rideIds, new Date(from), new Date(to), signal),
    enabled: rideIds.length > 0,
    ...rideCacheOptions,
  })

  const positionGroups = useMemo<PositionGroup[]>(() => {
    if (!locations.data || !selectedRides) return []
    const byId = new Map<string, typeof locations.data>()
    for (const location of locations.data) {
      const id = String(location.siriRideId)
      const group = byId.get(id)
      if (group) group.push(location)
      else byId.set(id, [location])
    }
    return Array.from(selectedRides, ([id, ride], idx) => {
      const pings = (byId.get(id) ?? []).map((location) => ({
        ...location,
        siriRideVehicleRef: location.siriRideVehicleRef ?? ride.vehicleRef,
        siriRideScheduledStartTime: location.siriRideScheduledStartTime ?? ride.scheduledStartTime,
      }))
      return {
        color: ROUTE_COLORS[idx % ROUTE_COLORS.length],
        label: vehicleIDFormat(ride.vehicleRef) ?? String(idx + 1),
        vehicleRef: ride.vehicleRef,
        positions: uniqBy(pings, locationFixKey).map(toPoint),
      }
    })
  }, [locations.data, selectedRides])

  // Fetch planned stops for the black polyline
  const stopsQuery = useQuery({
    queryFn: async ({ signal }) => {
      const scheduledTime = parsedStartTime?.scheduledTime
      const scheduledLine = parsedStartTime?.lineRef
      const [hour, minute] = scheduledTime ? scheduledTime.split(':').map(Number) : [0, 0]
      const rideStartTime = dayStart.hour(hour).minute(minute).second(0).millisecond(0)
      let routeIds: number[] | undefined
      if (selectedRoute?.routeIds && selectedRoute.routeIds.length > 0) {
        routeIds = selectedRoute.routeIds
      } else if (scheduledLine && operatorId) {
        routeIds = (await getRoutesByLineRef(operatorId, scheduledLine, date, signal)).map(
          (route) => route.id,
        )
      }
      if (!routeIds || routeIds.length === 0) return []
      return await getStopsForRouteAsync(routeIds, rideStartTime, signal)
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
      parsedStartTime?.lineRef,
      operatorId,
    ],
    enabled: !!(selectedRoute?.routeIds?.length || parsedStartTime?.lineRef),
  })

  return {
    positionGroups,
    plannedRouteStops: stopsQuery.data ?? [],
    options,
    startTime,
    locationsAreLoading: locations.isFetching,
    optionsAreLoading: departures.isFetching,
    routes,
    routeKey: routeKey ?? undefined,
    error,
    setStartTime,
    setRouteKey,
  }
}
