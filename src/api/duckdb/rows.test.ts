import { toJsonValue } from './rows'

describe('toJsonValue', () => {
  it('writes timestamps as ISO instants and dates as calendar days', () => {
    const instant = Date.UTC(2026, 11, 20, 22, 30)
    expect(toJsonValue(instant, 'Timestamp<MICROSECOND, UTC>')).toBe('2026-12-20T22:30:00.000Z')
    expect(toJsonValue(new Date(instant), 'Timestamp<MICROSECOND, UTC>')).toBe(
      '2026-12-20T22:30:00.000Z',
    )
    expect(toJsonValue(Date.UTC(2026, 11, 20), 'Date32<DAY>')).toBe('2026-12-20')
  })

  it('turns BIGINT into a number', () => {
    expect(toJsonValue(45685n, 'Int64')).toBe(45685)
  })

  it('keeps strings, numbers and nulls', () => {
    expect(toJsonValue('אגד', 'Utf8')).toBe('אגד')
    expect(toJsonValue(32.07, 'Float64')).toBe(32.07)
    expect(toJsonValue(null, 'Utf8')).toBeNull()
    expect(toJsonValue(undefined, 'Int32')).toBeNull()
  })
})
