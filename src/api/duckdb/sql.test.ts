import {
  apiDay,
  inIntegers,
  like,
  listValues,
  orderByClause,
  pageClause,
  sqlInstant,
  sqlString,
  UnsupportedRequest,
  whereClause,
} from './sql'

describe('literals', () => {
  it('doubles single quotes in strings', () => {
    expect(sqlString("O'Hara")).toBe("'O''Hara'")
  })

  it('writes instants in UTC', () => {
    expect(sqlInstant(new Date('2026-12-20T00:30:00+02:00'))).toBe(
      "TIMESTAMPTZ '2026-12-19T22:30:00.000Z'",
    )
  })

  it('reads a date parameter as the day the api-client would send', () => {
    expect(apiDay(new Date('2026-12-20T12:00:00Z'))).toBe('2026-12-20')
    expect(() => apiDay(new Date('nope'))).toThrow(UnsupportedRequest)
  })
})

describe('lists', () => {
  it('splits on commas and ignores blanks', () => {
    expect(listValues(' 3, 5,,')).toEqual(['3', '5'])
  })

  it('refuses more than 1000 items, as the API does', () => {
    expect(() => listValues(Array(1001).fill('1').join(','))).toThrow(UnsupportedRequest)
  })

  it('filters integer columns only with integers', () => {
    expect(inIntegers('r.operator_ref', '3,25')).toBe('r.operator_ref IN (3, 25)')
    expect(inIntegers('r.operator_ref', '')).toBeUndefined()
    expect(() => inIntegers('r.operator_ref', '3,x')).toThrow(UnsupportedRequest)
  })

  it('escapes LIKE with a backslash, like PostgreSQL', () => {
    expect(like('r.route_long_name', "%O'H%")).toBe("r.route_long_name LIKE '%O''H%' ESCAPE '\\'")
  })

  it('joins only the conditions that are present', () => {
    expect(whereClause([undefined, 'a = 1', undefined, 'b = 2'])).toBe('WHERE a = 1\n  AND b = 2')
    expect(whereClause([undefined])).toBe('')
  })
})

describe('orderByClause', () => {
  const columns = {
    id: { sql: ['r.date', 'r.line_ref'] },
    start_time: { sql: ['r.start_time'] },
    route_long_name: { sql: ['r.route_long_name'], text: true },
  }

  it('breaks ties by id descending, as the API does', () => {
    expect(orderByClause('start_time', columns)).toBe(
      'ORDER BY r.start_time ASC NULLS LAST, r.date DESC NULLS FIRST, r.line_ref DESC NULLS FIRST',
    )
  })

  it('adds no tiebreaker when id is already a key', () => {
    expect(orderByClause('id asc', columns)).toBe(
      'ORDER BY r.date ASC NULLS LAST, r.line_ref ASC NULLS LAST',
    )
  })

  it('sorts only a lowercase "desc" descending', () => {
    expect(orderByClause('start_time DESC, id', columns)).toBe(
      'ORDER BY r.start_time ASC NULLS LAST, r.date ASC NULLS LAST, r.line_ref ASC NULLS LAST',
    )
  })

  it('sorts text by its letters and digits, folding case and Hebrew final letters', () => {
    expect(orderByClause('route_long_name desc', columns)).toBe(
      "ORDER BY translate(lower(regexp_replace(r.route_long_name, '[^\\p{L}\\p{N}]', '', 'g')), 'ךםןףץ', 'כמנפצ') DESC NULLS FIRST, " +
        'r.route_long_name DESC NULLS FIRST, r.date DESC NULLS FIRST, r.line_ref DESC NULLS FIRST',
    )
  })

  it('refuses a field the row does not have', () => {
    expect(() => orderByClause('gtfs_route__date asc', columns)).toThrow(UnsupportedRequest)
    expect(() => orderByClause('toString', columns)).toThrow(UnsupportedRequest)
    expect(() => orderByClause('start_time asc nulls', columns)).toThrow(UnsupportedRequest)
  })
})

describe('pageClause', () => {
  it('defaults to 100 rows', () => {
    expect(pageClause()).toBe('LIMIT 100')
    expect(pageClause(0, 0)).toBe('LIMIT 100')
  })

  it('pages with an offset', () => {
    expect(pageClause(10000, 20000)).toBe('LIMIT 10000 OFFSET 20000')
  })

  it('refuses limits the API refuses', () => {
    expect(() => pageClause(15001)).toThrow(UnsupportedRequest)
    expect(() => pageClause(-1)).toThrow(UnsupportedRequest)
    expect(pageClause(100000, undefined, Number.MAX_SAFE_INTEGER)).toBe('LIMIT 100000')
  })
})
