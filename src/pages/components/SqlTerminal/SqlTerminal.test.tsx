import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import SqlTerminal from './SqlTerminal'

vi.mock('./duckdb', () => ({
  getConnection: () => Promise.resolve(),
  getCompletionCandidates: () =>
    Promise.resolve({ columns: ['lat', 'latitude', 'lon', 'longitude'], functions: [] }),
  runQuery: vi.fn(),
  cancelQuery: vi.fn(),
}))

beforeAll(() => {
  Element.prototype.scrollTo = () => {}
})

describe('SqlTerminal', () => {
  it('highlights the first suggestion after accepting one', async () => {
    render(<SqlTerminal onClose={() => {}} />)
    const input = screen.getByRole('textbox')
    await waitFor(() => expect(input).toBeEnabled())
    fireEvent.change(input, { target: { value: 'l' } })
    await screen.findByRole('option', { name: 'lon' })

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Tab' })

    expect(input).toHaveValue('lon')
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent(/^lon$/)
  })
})
