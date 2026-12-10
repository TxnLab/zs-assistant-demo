import {
  findDuplicateCharges,
  monthOverview,
  monthsWithData,
  searchTransactions,
  spendingSummary,
} from './queries'
import type { SpendingData, Transaction } from './types'

let n = 0
function tx(over: Partial<Transaction>): Transaction {
  n += 1
  return {
    id: `t${String(n).padStart(4, '0')}`,
    date: '2026-11-01',
    merchant: 'SHOP',
    memo: '',
    amountCents: 1000,
    category: 'Shopping',
    ...over,
  }
}

const data: SpendingData = {
  transactions: [
    tx({
      date: '2026-10-05',
      merchant: 'TRADER JOE S #552',
      amountCents: 5000,
      category: 'Groceries',
    }),
    tx({ date: '2026-10-20', merchant: 'AMZN MKTP US*AAA', amountCents: 9000 }),
    tx({
      date: '2026-10-21',
      merchant: 'AMZN MKTP US*AAA',
      amountCents: -9000,
    }),
    tx({
      date: '2026-11-03',
      merchant: 'DD *DOORDASH',
      amountCents: 3000,
      category: 'Dining',
      memo: 'Birthday dinner',
    }),
    tx({
      date: '2026-11-03',
      merchant: 'DD *DOORDASH',
      amountCents: 3000,
      category: 'Dining',
    }),
    tx({
      date: '2026-11-10',
      merchant: 'SQ *MYSTERY',
      amountCents: 2000,
      category: null,
    }),
    tx({
      date: '2026-11-10',
      merchant: 'TRADER JOE S #552',
      amountCents: 7000,
      category: 'Groceries',
    }),
  ],
  budgets: [
    { category: 'Groceries', monthlyCents: 60000 },
    { category: 'Travel', monthlyCents: 100000 },
  ],
}

describe('searchTransactions', () => {
  it('returns everything, newest first, with no filter', () => {
    const r = searchTransactions(data, {})
    expect(r.matched).toBe(7)
    expect(r.rows[0].date).toBe('2026-11-10')
    expect(r.rows.at(-1)!.date).toBe('2026-10-05')
  })

  it('matches text in merchant or memo, ignoring case', () => {
    expect(searchTransactions(data, { text: 'trader' }).matched).toBe(2)
    expect(searchTransactions(data, { text: 'BIRTHDAY' }).rows).toHaveLength(1)
    expect(searchTransactions(data, { text: '' }).matched).toBe(7)
  })

  it('filters by category, including uncategorised', () => {
    expect(searchTransactions(data, { category: 'Dining' }).matched).toBe(2)
    const u = searchTransactions(data, { category: 'uncategorised' })
    expect(u.rows.map((t) => t.merchant)).toEqual(['SQ *MYSTERY'])
  })

  it('treats from and to as inclusive', () => {
    const r = searchTransactions(data, { from: '2026-10-21', to: '2026-11-03' })
    expect(r.matched).toBe(3)
    expect(searchTransactions(data, { from: '2027-01-01' }).matched).toBe(0)
  })

  it('applies min and max to the absolute amount, inclusive', () => {
    const r = searchTransactions(data, { minCents: 9000, maxCents: 9000 })
    expect(r.rows.map((t) => t.amountCents).sort()).toEqual([-9000, 9000])
    expect(
      searchTransactions(data, { minCents: 3000, maxCents: 5000 }).matched,
    ).toBe(3)
  })

  it('reports matched and totalCents for every match, not just the limit', () => {
    const r = searchTransactions(data, { category: 'Dining' }, { limit: 1 })
    expect(r.rows).toHaveLength(1)
    expect(r.matched).toBe(2)
    expect(r.totalCents).toBe(6000)
    expect(searchTransactions(data, {}, { limit: 0 }).rows).toEqual([])
    expect(searchTransactions(data, {}, { limit: 0 }).matched).toBe(7)
  })

  it('subtracts refunds from the total', () => {
    expect(searchTransactions(data, { text: 'AMZN' }).totalCents).toBe(0)
    expect(searchTransactions(data, { text: 'AMZN' }).matched).toBe(2)
  })

  it('sorts oldest, newest and largest with a stable tiebreak', () => {
    const oldest = searchTransactions(data, {}, { sort: 'oldest' }).rows
    expect(oldest[0].date).toBe('2026-10-05')
    const largest = searchTransactions(data, {}, { sort: 'largest' }).rows
    expect(largest.slice(0, 2).map((t) => Math.abs(t.amountCents))).toEqual([
      9000, 9000,
    ])
    expect(largest[0].id < largest[1].id).toBe(true)
    const newest = searchTransactions(data, {}, { sort: 'newest' }).rows
    expect(newest[0].merchant).toBe('TRADER JOE S #552')
  })

  it('returns an empty result when nothing matches', () => {
    expect(searchTransactions(data, { text: 'zzz' })).toEqual({
      rows: [],
      matched: 0,
      totalCents: 0,
    })
  })

  it('does not reorder the data it was given', () => {
    const copy = [...data.transactions]
    searchTransactions(data, {}, { sort: 'largest' })
    expect(data.transactions).toEqual(copy)
  })
})

describe('spendingSummary', () => {
  it('groups by category, largest first, with Uncategorised for null', () => {
    const s = spendingSummary(data, { groupBy: 'category' })
    expect(s.groups.map((g) => g.key)).toEqual([
      'Groceries',
      'Dining',
      'Uncategorised',
      'Shopping',
    ])
    expect(s.groups[0]).toEqual({
      key: 'Groceries',
      totalCents: 12000,
      count: 2,
    })
    expect(s.totalCents).toBe(20000)
    expect(s.count).toBe(7)
  })

  it('groups by the exact merchant string', () => {
    const s = spendingSummary(data, { groupBy: 'merchant' })
    expect(s.groups[0].key).toBe('TRADER JOE S #552')
    expect(s.groups.find((g) => g.key === 'AMZN MKTP US*AAA')).toEqual({
      key: 'AMZN MKTP US*AAA',
      totalCents: 0,
      count: 2,
    })
  })

  it('groups by month, oldest first', () => {
    const s = spendingSummary(data, { groupBy: 'month' })
    expect(s.groups.map((g) => g.key)).toEqual(['2026-10', '2026-11'])
    expect(s.groups[0].totalCents).toBe(5000)
    expect(s.groups[1].totalCents).toBe(15000)
  })

  it('applies a filter to totals and counts', () => {
    const s = spendingSummary(data, {
      groupBy: 'category',
      filter: { from: '2026-11-01' },
    })
    expect(s.count).toBe(4)
    expect(s.totalCents).toBe(15000)
  })

  it('returns empty groups and zero totals for no matches', () => {
    expect(
      spendingSummary(data, { groupBy: 'month', filter: { text: 'zzz' } }),
    ).toEqual({ groups: [], totalCents: 0, count: 0 })
  })
})

describe('monthOverview', () => {
  it('lists spending and budgeted categories, largest first', () => {
    const o = monthOverview(data, '2026-11')
    expect(o).toMatchObject({
      month: '2026-11',
      totalCents: 15000,
      count: 4,
      uncategorised: 1,
    })
    expect(o.byCategory).toEqual([
      { category: 'Groceries', totalCents: 7000, count: 1, budgetCents: 60000 },
      { category: 'Dining', totalCents: 6000, count: 2, budgetCents: null },
      { category: 'Travel', totalCents: 0, count: 0, budgetCents: 100000 },
    ])
  })

  it('nets refunds within a category', () => {
    const o = monthOverview(data, '2026-10')
    expect(o.byCategory.find((c) => c.category === 'Shopping')).toMatchObject({
      totalCents: 0,
      count: 2,
    })
  })

  it('still shows budgets for a month with no spending', () => {
    const o = monthOverview(data, '2025-01')
    expect(o.totalCents).toBe(0)
    expect(o.count).toBe(0)
    expect(o.byCategory.map((c) => c.category)).toEqual(['Groceries', 'Travel'])
  })

  it('is empty when there is no spending and no budget', () => {
    expect(monthOverview({ transactions: [], budgets: [] }, '2026-11')).toEqual(
      {
        month: '2026-11',
        totalCents: 0,
        count: 0,
        uncategorised: 0,
        byCategory: [],
      },
    )
  })
})

describe('monthsWithData', () => {
  it('lists each month once, newest first', () => {
    expect(monthsWithData(data)).toEqual(['2026-11', '2026-10'])
    expect(monthsWithData({ transactions: [], budgets: [] })).toEqual([])
  })
})

describe('findDuplicateCharges', () => {
  it('groups same merchant, amount and day', () => {
    const groups = findDuplicateCharges(data)
    expect(groups).toHaveLength(1)
    expect(groups[0].map((t) => t.merchant)).toEqual([
      'DD *DOORDASH',
      'DD *DOORDASH',
    ])
  })

  it('does not pair a charge with its refund or a different day', () => {
    expect(findDuplicateCharges(data, { text: 'AMZN' })).toEqual([])
    expect(findDuplicateCharges(data, { text: 'trader' })).toEqual([])
  })

  it('respects the filter', () => {
    expect(findDuplicateCharges(data, { to: '2026-10-31' })).toEqual([])
  })
})
