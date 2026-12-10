import { act, render, screen } from '@testing-library/react'
import {
  HIGHLIGHT_MS,
  categoryKey,
  clearHighlights,
  highlight,
  isHighlighted,
  useHighlighted,
} from './highlight'

function Probe({ id }: { id: string }) {
  return <span data-testid={id}>{useHighlighted(id) ? 'lit' : 'off'}</span>
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  clearHighlights()
  vi.useRealTimers()
})

describe('highlight', () => {
  it('lights only the keys it is given, for HIGHLIGHT_MS', () => {
    render(
      <>
        <Probe id="t0001" />
        <Probe id="t0002" />
      </>,
    )
    act(() => highlight(['t0001']))
    expect(screen.getByTestId('t0001')).toHaveTextContent('lit')
    expect(screen.getByTestId('t0002')).toHaveTextContent('off')

    act(() => vi.advanceTimersByTime(HIGHLIGHT_MS - 1))
    expect(screen.getByTestId('t0001')).toHaveTextContent('lit')
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByTestId('t0001')).toHaveTextContent('off')
  })

  it('a second highlight of a lit key restarts its timer', () => {
    highlight(['t0001'])
    vi.advanceTimersByTime(HIGHLIGHT_MS - 100)
    highlight(['t0001'])
    vi.advanceTimersByTime(HIGHLIGHT_MS - 100)
    expect(isHighlighted('t0001')).toBe(true)
    vi.advanceTimersByTime(100)
    expect(isHighlighted('t0001')).toBe(false)
  })

  it('takes a custom duration, and clearHighlights ends them all', () => {
    highlight(['a', 'b'], 10_000)
    vi.advanceTimersByTime(HIGHLIGHT_MS)
    expect(isHighlighted('a')).toBe(true)
    clearHighlights()
    expect(isHighlighted('a')).toBe(false)
    expect(isHighlighted('b')).toBe(false)
  })

  it('names categories apart from transaction ids', () => {
    expect(categoryKey('Dining')).toBe('category:Dining')
    expect(categoryKey('uncategorised')).toBe('category:uncategorised')
  })
})
