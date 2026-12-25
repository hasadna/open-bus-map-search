// Shared deterministic test-data helpers. No runtime randomness.
export function generator(seed: number) {
  let state = seed >>> 0
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % max
  }
}

export function shuffled<T>(input: T[], next: ReturnType<typeof generator>): T[] {
  const result = [...input]
  for (let i = result.length - 1; i > 0; i--) {
    const j = next(i + 1)
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}
