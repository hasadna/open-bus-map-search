import { applyStrideApiBasePath, STRIDE_API_CONFIG } from './apiConfig'
import {
  isStrideLiteConfigured,
  isStrideLiteSelected,
  setStrideLiteApiBasePath,
  setStrideBackend,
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
    localStorage.setItem('strideLiteEnabled', 'false')
    expect(isStrideLiteSelected()).toBe(false)
    expect(strideApiBasePath()).toBe(PRODUCTION)
  })

  test('opting in alone does not move anyone off production either', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    setStrideBackend('clickhouse')
    expect(strideApiBasePath()).toBe(PRODUCTION)
  })

  test('both gates open routes Stride calls to the experimental backend', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example/')
    setStrideBackend('clickhouse')
    expect(isStrideLiteSelected()).toBe(true)
    expect(strideApiBasePath()).toBe('https://stride-lite.example')
  })

  test('a runtime URL can be configured even when no build-time URL exists', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    setStrideLiteApiBasePath('https://runtime.example/api/')
    expect(strideLiteApiBasePath()).toBe('https://runtime.example/api')
    expect(isStrideLiteConfigured()).toBe(true)
    setStrideBackend('clickhouse')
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
    setStrideBackend('postgres')
    applyStrideApiBasePath('https://runtime.example')
    expect(STRIDE_API_CONFIG.basePath).toBe(PRODUCTION)
    setStrideBackend('clickhouse')
    applyStrideApiBasePath()
    expect(STRIDE_API_CONFIG.basePath).toBe('https://runtime.example')
    setStrideBackend('postgres')
    applyStrideApiBasePath()
    expect(STRIDE_API_CONFIG.basePath).toBe(PRODUCTION)
  })

  test('opting back out returns to production', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    setStrideBackend('clickhouse')
    setStrideBackend('postgres')
    expect(strideApiBasePath()).toBe(PRODUCTION)
  })

  test('nothing is kept across visits while the experimental backend is in use', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    setStrideBackend('postgres')
    expect(shouldPersistQueries()).toBe(true)
    setStrideBackend('clickhouse')
    expect(shouldPersistQueries()).toBe(false)
  })
})
