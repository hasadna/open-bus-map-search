import { dayOfNaturalId, isSurrogateId, naturalId, surrogateId } from './surrogateIds'

describe('surrogate ids', () => {
  it('issues one negative id per key and resolves it back', () => {
    const id = surrogateId('gtfs_route', '2026-12-20:1')
    expect(isSurrogateId(id)).toBe(true)
    expect(surrogateId('gtfs_route', '2026-12-20:1')).toBe(id)
    expect(naturalId('gtfs_route', id)).toBe('2026-12-20:1')
  })

  it('keeps entities apart even when their keys are equal', () => {
    const route = surrogateId('gtfs_route', '2026-12-20:38831')
    const stop = surrogateId('gtfs_stop', '2026-12-20:38831')
    expect(stop).not.toBe(route)
    expect(() => naturalId('gtfs_route', stop)).toThrow(/not a gtfs_route id/)
  })

  it('does not resolve ids it never issued', () => {
    expect(isSurrogateId(10121534)).toBe(false)
    expect(() => naturalId('gtfs_route', 10121534)).toThrow()
    expect(() => naturalId('gtfs_route', -999999)).toThrow()
  })

  it('reads the file day from a GTFS key', () => {
    expect(dayOfNaturalId('2026-12-20:585052695_201226:56')).toBe('2026-12-20')
    expect(() => dayOfNaturalId('43127;3;2026-12-20-586041970')).toThrow()
  })
})
