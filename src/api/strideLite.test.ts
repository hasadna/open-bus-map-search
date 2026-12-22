import { applyStrideApiBasePath, STRIDE_API_CONFIG } from './apiConfig'
import { setDuckdbDataLayerSelected } from './duckdb/selection'
import {
  isStrideLiteConfigured,
  isStrideLiteSelected,
  setStrideLiteApiBasePath,
  setStrideLiteOptedIn,
  shouldPersistQueries,
  strideApiBasePath,
  strideLiteApiBasePath,
} from './strideLite'

const PRODUCTION = process.env.VITE_STRIDE_API

afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

describe('stride-lite opt-in', () => {
  test('production is the default, with no URL configured', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    expect(isStrideLiteConfigured()).toBe(false)
    expect(strideApiBasePath()).toBe(PRODUCTION)
  })

  test('a visitor who never chose is on the experimental backend once a URL is configured', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    expect(isStrideLiteConfigured()).toBe(true)
    expect(isStrideLiteSelected()).toBe(true)
    expect(strideApiBasePath()).toBe('https://stride-lite.example')
  })

  test('a visitor who switched back to production stays there', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    setStrideLiteOptedIn(false)
    expect(isStrideLiteSelected()).toBe(false)
    expect(strideApiBasePath()).toBe(PRODUCTION)
  })

  test('opting in alone does not move anyone off production either', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    setStrideLiteOptedIn(true)
    expect(strideApiBasePath()).toBe(PRODUCTION)
  })

  test('both gates open routes Stride calls to the experimental backend', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example/')
    setStrideLiteOptedIn(true)
    expect(isStrideLiteSelected()).toBe(true)
    expect(strideApiBasePath()).toBe('https://stride-lite.example')
  })

  test('a runtime URL can be configured even when no build-time URL exists', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    setStrideLiteApiBasePath('https://runtime.example/api/')
    expect(strideLiteApiBasePath()).toBe('https://runtime.example/api')
    expect(isStrideLiteConfigured()).toBe(true)
    setStrideLiteOptedIn(true)
    expect(strideApiBasePath()).toBe('https://runtime.example/api')
  })

  test('a runtime URL overrides the build-time default and can be reset', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://build.example')
    setStrideLiteApiBasePath('https://runtime.example')
    expect(strideLiteApiBasePath()).toBe('https://runtime.example')
    setStrideLiteApiBasePath('')
    expect(strideLiteApiBasePath()).toBe('https://build.example')
  })

  test('changing the runtime URL updates the shared API client config without a reload', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    setStrideLiteOptedIn(false)
    applyStrideApiBasePath('https://runtime.example')
    expect(STRIDE_API_CONFIG.basePath).toBe(PRODUCTION)
    setStrideLiteOptedIn(true)
    applyStrideApiBasePath()
    expect(STRIDE_API_CONFIG.basePath).toBe('https://runtime.example')
    setStrideLiteOptedIn(false)
    applyStrideApiBasePath()
    expect(STRIDE_API_CONFIG.basePath).toBe(PRODUCTION)
  })

  test('opting back out returns to production', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    setStrideLiteOptedIn(true)
    setStrideLiteOptedIn(false)
    expect(strideApiBasePath()).toBe(PRODUCTION)
  })

  test('nothing is kept across visits while the experimental backend is in use', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    setStrideLiteOptedIn(false)
    expect(shouldPersistQueries()).toBe(true)
    setStrideLiteOptedIn(true)
    expect(shouldPersistQueries()).toBe(false)
  })

  test('nothing is kept across visits while the DuckDB data layer is on', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    expect(shouldPersistQueries()).toBe(true)
    setDuckdbDataLayerSelected(true)
    expect(shouldPersistQueries()).toBe(false)
  })
})
