import type { SpendingData, Transaction } from '../data'
import {
  compareWithPrevious,
  monthKey,
  monthRange,
  previousMonth,
  uncategorisedIn,
} from './month-stats'

function tx(
  date: string,
  amountCents: number,
  category: Transaction['category'] = 'Dining',
): Transaction {
  return {
    id: date + amountCents,
    date,
    merchant: 'M',
    memo: '',
    amountCents,
    category,
  }
}

const data: SpendingData = {
  budgets: [],
  transactions: [
    tx('2026-10-31', 999),
    tx('2026-11-02', 1000),
    tx('2026-11-10', 2000),
    tx('2026-11-11', 4000),
    tx('2026-12-03', 5000),
    tx('2026-12-04', 700, null),
    tx('2026-12-05', -200, null),
  ],
}

describe('month arithmetic', () => {
  it('steps back across a year', () => {
    expect(previousMonth('2026-12')).toBe('2026-11')
    expect(previousMonth('2026-01')).toBe('2025-12')
  })

  it('keys the local month', () => {
    expect(monthKey(new Date(2026, 0, 31, 23, 59))).toBe('2026-01')
  })

  it('covers every day of a month', () => {
    expect(monthRange('2026-02')).toEqual({
      from: '2026-02-01',
      to: '2026-02-31',
    })
  })
})

describe('compareWithPrevious', () => {
  it('compares a finished month with the whole of the last', () => {
    expect(
      compareWithPrevious(data, '2026-11', 7000, new Date(2027, 0, 5)),
    ).toEqual({
      month: '2026-10',
      throughDay: null,
      totalCents: 999,
      deltaCents: 6001,
    })
  })

  it('compares a month under way with the same days of the last', () => {
    expect(
      compareWithPrevious(data, '2026-12', 5500, new Date(2026, 11, 10)),
    ).toEqual({
      month: '2026-11',
      throughDay: 10,
      totalCents: 3000,
      deltaCents: 2500,
    })
  })

  it('has nothing to say about the first month on record', () => {
    expect(
      compareWithPrevious(data, '2026-10', 999, new Date(2026, 11, 10)),
    ).toBeNull()
  })
})

it('totals uncategorised rows, refunds included', () => {
  expect(uncategorisedIn(data, '2026-12')).toEqual({
    count: 2,
    totalCents: 500,
  })
  expect(uncategorisedIn(data, '2026-11')).toEqual({ count: 0, totalCents: 0 })
})
