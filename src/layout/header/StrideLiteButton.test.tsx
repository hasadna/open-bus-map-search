import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { ReactGA } from 'src/analytics'
import { isStrideLiteSelected, strideBackend, shouldPersistQueries } from 'src/api/strideLite'
import { StrideLiteButton } from './StrideLiteButton'

afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

const renderButton = (client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <StrideLiteButton />
    </QueryClientProvider>,
  )

describe('StrideLiteButton', () => {
  test('opts this browser out and back in, forgetting what the other backend answered', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    const client = new QueryClient()
    client.setQueryData(['gtfs_routes'], [{ id: 1 }])
    renderButton(client)

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'postgres' } })
    expect(isStrideLiteSelected()).toBe(false)
    expect(client.getQueryData(['gtfs_routes'])).toBeUndefined()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'clickhouse' } })
    expect(isStrideLiteSelected()).toBe(true)
  })

  test('reports each switch to analytics, naming the backend switched to', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    const event = vi.spyOn(ReactGA, 'event').mockImplementation(() => {})
    renderButton()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'postgres' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'clickhouse' } })
    expect(event.mock.calls).toEqual([
      ['api_backend_switch', { api_backend: 'production' }],
      ['api_backend_switch', { api_backend: 'stride-lite' }],
    ])
  })

  test('offers DuckDB and disables ClickHouse when no experimental API is configured', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    renderButton()
    expect(screen.getByRole('option', { name: 'ClickHouse' })).toBeDisabled()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'duckdb' } })
    expect(strideBackend()).toBe('duckdb')
    expect(shouldPersistQueries()).toBe(false)
  })
})
