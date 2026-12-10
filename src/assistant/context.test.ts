import { createStore } from '../data'
import type { SpendingData, Transaction } from '../data'
import { contextPack } from './context'

const NOW = new Date(2026, 11, 10)

let n = 0
function tx(
  date: string,
  amountCents: number,
  category: Transaction['category'],
  merchant = 'SOME SHOP',
): Transaction {
  return {
    id: `t${String(++n).padStart(4, '0')}`,
    date,
    merchant,
    memo: '',
    amountCents,
    category,
  }
}

const data: SpendingData = {
  transactions: [
    tx('2026-10-05', 10000, 'Dining'),
    tx('2026-10-20', 5000, 'Groceries'),
    tx('2026-11-02', 33000, 'Dining'),
    tx('2026-11-03', 12000, 'Groceries'),
    tx('2026-11-04', -2000, 'Groceries'),
    tx('2026-11-05', 99900, 'Housing'),
    tx('2026-11-06', 4100, null, 'SQ *HALCYON GOODS'),
    tx('2026-11-30', 900, null, 'TST* LAST DAY'),
    tx('2026-12-01', 1234, null),
  ],
  budgets: [
    { category: 'Dining', monthlyCents: 33000 },
    { category: 'Groceries', monthlyCents: 15000 },
    { category: 'Transport', monthlyCents: 17000 },
    { category: 'Health', monthlyCents: 5000 },
  ],
}

describe('contextPack', () => {
  const pack = contextPack(data, '2026-11', NOW)

  it('gives today’s date and weekday', () => {
    expect(pack).toContain('Today: 2026-12-10 (Thursday).')
  })

  it('gives the range of months the data covers', () => {
    expect(pack).toContain('The data covers October 2026 to December 2026.')
  })

  it('lists the fixed categories', () => {
    expect(pack).toContain(
      'Categories: Groceries, Dining, Transport, Housing, Utilities, Subscriptions, Shopping, Health, Travel, Entertainment, Other.',
    )
  })

  it('gives the month on screen: total, count and the uncategorised', () => {
    expect(pack).toContain('Month on screen: November 2026\n')
    // 33000 + 12000 - 2000 + 99900 + 4100 + 900
    expect(pack).toContain('Total spent $1,479.00 in 6 transactions.')
    expect(pack).toContain('Uncategorised: 2 transactions, $50.00.')
  })

  it('counts a last-day row in the month, and leaves the next month out', () => {
    expect(pack).not.toContain('$12.34')
    expect(pack).toContain('2 transactions, $50.00')
  })

  it('says over, under, exactly on, and no budget', () => {
    expect(pack).toContain('- Housing: $999.00 in 1, no budget')
    expect(pack).toContain(
      '- Dining: $330.00 in 1, budget $330.00, exactly on it',
    )
    expect(pack).toContain(
      '- Groceries: $100.00 in 2, budget $150.00, under by $50.00',
    )
  })

  it('says over by when spending passes the budget', () => {
    const over = contextPack(
      {
        transactions: [tx('2026-11-02', 33001, 'Dining')],
        budgets: data.budgets,
      },
      '2026-11',
      NOW,
    )
    expect(over).toContain('budget $330.00, over by $0.01')
  })

  it('shows a budgeted category with nothing spent', () => {
    expect(pack).toContain(
      '- Transport: $0.00 in 0, budget $170.00, under by $170.00',
    )
  })

  it('leaves out a category with no spending and no budget', () => {
    expect(pack).not.toContain('- Travel')
  })

  it('compares with the previous month', () => {
    expect(pack).toContain(
      'Previous month, October 2026: $150.00 in 2 transactions.',
    )
  })

  it('looks back across a year end', () => {
    const jan = contextPack(
      {
        transactions: [
          tx('2025-12-31', 700, 'Other'),
          tx('2026-01-01', 100, 'Other'),
        ],
        budgets: [],
      },
      '2026-01',
      NOW,
    )
    expect(jan).toContain(
      'Previous month, December 2025: $7.00 in 1 transactions.',
    )
  })

  it('says so when the previous month has no data', () => {
    const first = contextPack(data, '2026-10', NOW)
    expect(first).toContain('Previous month, September 2026: no data.')
  })

  it('marks the month that is still going', () => {
    expect(contextPack(data, '2026-12', NOW)).toContain(
      'Month on screen: December 2026 (still in progress)',
    )
    expect(pack).not.toContain('in progress')
  })

  it('copes with a month that has no rows', () => {
    const empty = contextPack(data, '2027-03', NOW)
    expect(empty).toContain('Total spent $0.00 in 0 transactions.')
    expect(empty).toContain('Uncategorised: 0 transactions, $0.00.')
  })

  it('copes with no data at all', () => {
    const none = contextPack({ transactions: [], budgets: [] }, '2026-12', NOW)
    expect(none).toContain('The data is empty.')
  })

  it('holds no merchant text, so nothing in it needs fencing', () => {
    expect(pack).not.toContain('HALCYON')
    expect(pack).not.toContain('LAST DAY')
    expect(pack).not.toContain('<<<')
  })

  it('stays small on the seeded year', () => {
    const store = createStore({ storage: undefined, now: () => NOW })
    const seeded = contextPack(store.get(), '2026-11', NOW)
    // About 4 characters a token: the brief is under ~400 tokens.
    expect(seeded.length).toBeLessThan(1600)
    expect(seeded).toContain('Month on screen: November 2026')
  })
})
