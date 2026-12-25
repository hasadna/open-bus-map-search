import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { ReactGA } from 'src/analytics'
import { shouldPersistQueries } from 'src/api/strideLite'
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
  test('cycles through all three backends and clears the previous backend data', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    const client = new QueryClient()
    client.setQueryData(['gtfs_routes'], [{ id: 1 }])
    renderButton(client)

    fireEvent.click(screen.getByRole('button', { name: /ClickHouse/ }))
    expect(screen.getByRole('button', { name: /DuckDB/ })).toBeInTheDocument()
    expect(client.getQueryData(['gtfs_routes'])).toBeUndefined()

    fireEvent.click(screen.getByRole('button', { name: /DuckDB/ }))
    fireEvent.click(screen.getByRole('button', { name: /PostgreSQL/ }))
    expect(screen.getByRole('button', { name: /ClickHouse/ })).toBeInTheDocument()
  })

  test('reports each switch to analytics, naming the backend switched to', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', 'https://stride-lite.example')
    const event = vi.spyOn(ReactGA, 'event').mockImplementation(() => {})
    renderButton()

    fireEvent.click(screen.getByRole('button', { name: /ClickHouse/ }))
    fireEvent.click(screen.getByRole('button', { name: /DuckDB/ }))
    fireEvent.click(screen.getByRole('button', { name: /PostgreSQL/ }))
    expect(event.mock.calls).toEqual([
      ['api_backend_switch', { api_backend: 'duckdb' }],
      ['api_backend_switch', { api_backend: 'production' }],
      ['api_backend_switch', { api_backend: 'stride-lite' }],
    ])
  })

  test('cycles between PostgreSQL and DuckDB when ClickHouse is unavailable', () => {
    vi.stubEnv('VITE_STRIDE_LITE_API', '')
    renderButton()
    fireEvent.click(screen.getByRole('button', { name: /PostgreSQL/ }))
    expect(screen.getByRole('button', { name: /DuckDB/ })).toBeInTheDocument()
    expect(shouldPersistQueries()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /DuckDB/ }))
    expect(screen.getByRole('button', { name: /PostgreSQL/ })).toBeInTheDocument()
  })
})
