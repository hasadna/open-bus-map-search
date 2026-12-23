import dayjs, { Dayjs } from 'src/dayjs'
import { convertGapsToHourlyStruct, getCutoffDate } from './useGapsList'

const mockTime = (hhmm: string) => ({ format: () => hhmm }) as unknown as Dayjs

describe('convertGapsToHourlyStruct', () => {
  it('returns an empty array for an empty gaps list', () => {
    expect(convertGapsToHourlyStruct([])).toEqual([])
  })

  it('ignores rides without plannedStartTime', () => {
    const result = convertGapsToHourlyStruct([{ plannedStartTime: undefined }])
    expect(result).toEqual([])
  })

  it('counts planned and actual rides correctly', () => {
    const result = convertGapsToHourlyStruct([
      { plannedStartTime: mockTime('06:00'), actualStartTime: mockTime('06:01') },
      { plannedStartTime: mockTime('07:00') },
    ])
    expect(result).toEqual([
      { planned_hour: '06:00', planned_rides: 1, actual_rides: 1 },
      { planned_hour: '07:00', planned_rides: 1, actual_rides: 0 },
    ])
  })

  it('aggregates rides with the same planned hour across multiple days', () => {
    const result = convertGapsToHourlyStruct([
      { plannedStartTime: mockTime('06:00'), actualStartTime: mockTime('06:01') },
      { plannedStartTime: mockTime('06:00'), actualStartTime: mockTime('06:02') },
      { plannedStartTime: mockTime('06:00') },
    ])
    expect(result).toEqual([{ planned_hour: '06:00', planned_rides: 3, actual_rides: 2 }])
  })
})

describe('getCutoffDate', () => {
  const rides = [
    { plannedStartTime: dayjs('2023-08-13T07:00:00Z') },
    { plannedStartTime: dayjs('2023-08-14T07:00:00Z') },
    { plannedStartTime: undefined },
  ]

  it('returns undefined when fewer rides than the limit came back', () => {
    expect(getCutoffDate(rides, 4)).toBeUndefined()
  })

  it('returns the latest planned ride when the limit was reached', () => {
    expect(getCutoffDate(rides, 3)?.format('YYYY-MM-DD')).toBe('2023-08-14')
  })

  it('returns undefined for an empty list', () => {
    expect(getCutoffDate([])).toBeUndefined()
  })
})
