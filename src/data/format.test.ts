// The project ships no Node types; this test only needs the env bag.
declare const process: { env: Record<string, string | undefined> }

import { formatCents, formatDay, formatMonth } from './format'

describe('formatCents', () => {
  it('formats dollars and cents with grouping', () => {
    expect(formatCents(123456)).toBe('$1,234.56')
    expect(formatCents(5)).toBe('$0.05')
    expect(formatCents(100000000)).toBe('$1,000,000.00')
  })

  it('puts the sign before the dollar sign', () => {
    expect(formatCents(-1200)).toBe('-$12.00')
  })

  it('never prints negative zero', () => {
    expect(formatCents(0)).toBe('$0.00')
    expect(formatCents(-0)).toBe('$0.00')
  })
})

describe('formatMonth and formatDay', () => {
  it('formats a month', () => {
    expect(formatMonth('2026-11')).toBe('November 2026')
    expect(formatMonth('2027-01')).toBe('January 2027')
  })

  it('formats a day without a year', () => {
    expect(formatDay('2026-11-03')).toBe('Nov 3')
    expect(formatDay('2026-12-31')).toBe('Dec 31')
    expect(formatDay('2028-02-29')).toBe('Feb 29')
  })

  it('returns malformed input unchanged', () => {
    expect(formatMonth('soon')).toBe('soon')
    expect(formatMonth('2026-13')).toBe('2026-13')
    expect(formatDay('2026-02-31')).toBe('2026-02-31')
    expect(formatDay('')).toBe('')
  })

  describe('time zones', () => {
    const original = process.env.TZ
    afterEach(() => {
      if (original === undefined) delete process.env.TZ
      else process.env.TZ = original
    })

    it.each(['America/Los_Angeles', 'Pacific/Auckland', 'UTC'])(
      'gives the same day under %s',
      (tz) => {
        process.env.TZ = tz
        expect(formatDay('2026-11-01')).toBe('Nov 1')
        expect(formatDay('2026-12-31')).toBe('Dec 31')
        expect(formatMonth('2026-03')).toBe('March 2026')
      },
    )
  })
})
