import {
  DEFAULT_BUDGETS,
  INJECTION_DEMO_MEMO,
  findInjectionDemoId,
  seedData,
} from './seed'
import { CATEGORIES } from './types'
import type { Transaction } from './types'

const NOW = new Date(2026, 11, 10, 9, 0)
const data = seedData(NOW)
const txns = data.transactions

function month(t: Transaction) {
  return t.date.slice(0, 7)
}

function monthTotals(rows: readonly Transaction[]) {
  const totals = new Map<string, number>()
  for (const t of rows) {
    totals.set(month(t), (totals.get(month(t)) ?? 0) + t.amountCents)
  }
  return totals
}

describe('seedData shape', () => {
  it('has about 600 transactions with ids in date order', () => {
    expect(txns.length).toBeGreaterThan(540)
    expect(txns.length).toBeLessThan(680)
    txns.forEach((t, i) => {
      expect(t.id).toBe(`t${String(i + 1).padStart(4, '0')}`)
      if (i > 0) expect(t.date >= txns[i - 1].date).toBe(true)
    })
  })

  it('covers the 12 months ending with the current one, none in the future', () => {
    const months = [...new Set(txns.map(month))]
    expect(months).toHaveLength(12)
    expect(months[0]).toBe('2026-01')
    expect(months[11]).toBe('2026-12')
    expect(txns.at(-1)!.date <= '2026-12-10').toBe(true)
  })

  it('uses whole cents, real categories and statement-style merchants', () => {
    for (const t of txns) {
      expect(Number.isInteger(t.amountCents)).toBe(true)
      expect(t.category === null || CATEGORIES.includes(t.category)).toBe(true)
      expect(t.merchant).toBe(t.merchant.toUpperCase())
    }
  })

  it('returns the default budgets on 5 or 6 categories', () => {
    expect(data.budgets).toEqual(DEFAULT_BUDGETS)
    expect(data.budgets.length).toBeGreaterThanOrEqual(5)
    expect(data.budgets.length).toBeLessThanOrEqual(6)
  })
})

describe('seedData determinism', () => {
  it('is identical for the same day, whatever the time', () => {
    expect(seedData(new Date(2026, 11, 10, 0, 1))).toEqual(
      seedData(new Date(2026, 11, 10, 23, 59)),
    )
  })

  it('differs on a later day only by rows dated after the earlier day', () => {
    const later = seedData(new Date(2026, 11, 20)).transactions
    expect(later.slice(0, txns.length)).toEqual(txns)
    for (const t of later.slice(txns.length)) {
      expect(t.date > '2026-12-10').toBe(true)
    }
  })

  it('draws a calendar month the same way whichever window it sits in', () => {
    const groceries = (rows: readonly Transaction[]) =>
      rows
        .filter((t) => t.category === 'Groceries' && month(t) === '2026-03')
        .map((t) => ({ ...t, id: '' }))
    const next = seedData(new Date(2027, 0, 10)).transactions
    expect(groceries(txns).length).toBeGreaterThan(5)
    expect(groceries(next)).toEqual(groceries(txns))
  })
})

describe.each([
  ['mid-month', new Date(2026, 11, 10, 9, 0)],
  ['first of the month', new Date(2026, 11, 1, 0, 5)],
  ['last day, late evening', new Date(2027, 2, 31, 23, 30)],
  ['a leap day', new Date(2028, 1, 29, 12, 0)],
  ['new year`s eve', new Date(2026, 11, 31, 23, 59)],
])('seedData on %s', (_label, now) => {
  const d = seedData(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`

  it('puts nothing after today and spans 12 months', () => {
    expect(d.transactions.at(-1)!.date <= today).toBe(true)
    expect(new Set(d.transactions.map(month)).size).toBe(12)
    expect(month(d.transactions.at(-1)!)).toBe(today.slice(0, 7))
  })

  it('holds every story', () => {
    const rows = d.transactions
    expect(rows.filter((t) => t.amountCents < 0).length).toBeGreaterThanOrEqual(
      2,
    )
    const uncategorised = rows.filter((t) => t.category === null)
    expect(uncategorised.length).toBeGreaterThanOrEqual(20)
    expect(uncategorised.length).toBeLessThanOrEqual(30)
    expect(rows.filter((t) => t.memo === INJECTION_DEMO_MEMO)).toHaveLength(1)
    expect(
      rows.filter((t) => t.merchant === 'PARKVIEW APARTMENTS RENT'),
    ).toHaveLength(12)
  })
})

describe('story 1: recurring charges', () => {
  it('pays rent on the 1st every month', () => {
    const rent = txns.filter((t) => t.category === 'Housing')
    expect(rent).toHaveLength(12)
    for (const t of rent) expect(t.date.endsWith('-01')).toBe(true)
    expect(new Set(rent.map((t) => t.amountCents)).size).toBe(1)
  })

  it('has 5 or 6 monthly subscriptions', () => {
    const byMerchant = new Map<string, Transaction[]>()
    for (const t of txns.filter((t) => t.category === 'Subscriptions')) {
      byMerchant.set(t.merchant, [...(byMerchant.get(t.merchant) ?? []), t])
    }
    expect(byMerchant.size).toBeGreaterThanOrEqual(5)
    expect(byMerchant.size).toBeLessThanOrEqual(6)
    for (const rows of byMerchant.values()) {
      // The newest month may not have reached this charge's day yet.
      expect(new Set(rows.map(month)).size).toBe(rows.length)
      expect(rows.length).toBeGreaterThanOrEqual(11)
    }
  })

  it('has utilities every month that follow the seasons', () => {
    const electric = txns.filter((t) => t.merchant === 'PG&E WEB ONLINE')
    expect(electric.length).toBeGreaterThanOrEqual(11)
    const byMonth = new Map(electric.map((t) => [month(t), t.amountCents]))
    expect(byMonth.get('2026-01')!).toBeGreaterThan(
      byMonth.get('2026-04')! * 1.3,
    )
    expect(byMonth.get('2026-07')!).toBeGreaterThan(
      byMonth.get('2026-04')! * 1.3,
    )
    const utilities = txns.filter((t) => t.category === 'Utilities')
    expect(new Set(utilities.map(month)).size).toBe(12)
    expect(new Set(electric.map((t) => t.amountCents)).size).toBe(
      electric.length,
    )
  })
})

describe('story 2: a subscription that went up', () => {
  it('has exactly one subscription with two prices, the later one higher', () => {
    const rows = txns.filter((t) => t.category === 'Subscriptions')
    const changed = new Set<string>()
    for (const m of new Set(rows.map((t) => t.merchant))) {
      const prices = new Set(
        rows.filter((t) => t.merchant === m).map((t) => t.amountCents),
      )
      if (prices.size > 1) changed.add(m)
    }
    expect([...changed]).toEqual(['NETFLIX.COM'])
    const n = rows.filter((t) => t.merchant === 'NETFLIX.COM')
    expect(n[0].amountCents).toBe(1549)
    expect(n.at(-1)!.amountCents).toBe(1799)
    const firstHigh = n.findIndex((t) => t.amountCents === 1799)
    expect(firstHigh).toBeGreaterThan(0)
    expect(n.slice(firstHigh).every((t) => t.amountCents === 1799)).toBe(true)
  })
})

describe('story 3: a double charge', () => {
  it('has exactly one identical same-day pair, in the last 3 months', () => {
    const groups = new Map<string, Transaction[]>()
    for (const t of txns) {
      const k = `${t.date}|${t.merchant}|${t.amountCents}`
      groups.set(k, [...(groups.get(k) ?? []), t])
    }
    const dupes = [...groups.values()].filter((g) => g.length > 1)
    expect(dupes).toHaveLength(1)
    expect(dupes[0]).toHaveLength(2)
    expect(dupes[0][0].date >= '2026-10-01').toBe(true)
  })
})

describe('story 4: a travel-heavy month', () => {
  it('has a flight, a hotel and charges in another city, 3 to 5 months ago', () => {
    const travel = txns.filter((t) => t.category === 'Travel')
    expect(new Set(travel.map(month))).toEqual(new Set(['2026-08']))
    expect(travel.some((t) => t.merchant.startsWith('UNITED'))).toBe(true)
    expect(travel.some((t) => t.merchant.startsWith('HYATT'))).toBe(true)
    const away = txns.filter((t) => t.merchant.includes('CHICAGO'))
    expect(away.length).toBeGreaterThanOrEqual(5)
    expect(new Set(away.map(month))).toEqual(new Set(['2026-08']))
  })

  it('is clearly the biggest month', () => {
    const totals = monthTotals(txns)
    const travel = totals.get('2026-08')!
    totals.delete('2026-08')
    totals.delete('2026-12') // a month still under way is not a fair rival
    expect(travel).toBeGreaterThan(Math.max(...totals.values()) * 1.25)
  })
})

describe('story 5: refunds', () => {
  it('has at least two returns, each matching an earlier purchase', () => {
    const refunds = txns.filter((t) => t.amountCents < 0)
    expect(refunds.length).toBeGreaterThanOrEqual(2)
    for (const r of refunds) {
      const bought = txns.find(
        (t) =>
          t.merchant === r.merchant &&
          t.amountCents === -r.amountCents &&
          t.date < r.date,
      )
      expect(bought, r.merchant).toBeDefined()
    }
  })
})

describe('story 6: uncategorised rows', () => {
  const uncategorised = txns.filter((t) => t.category === null)

  it('has 20 to 30, concentrated in the two newest months', () => {
    expect(uncategorised.length).toBeGreaterThanOrEqual(20)
    expect(uncategorised.length).toBeLessThanOrEqual(30)
    const recent = uncategorised.filter((t) => t.date >= '2026-10-01')
    expect(recent.length).toBeGreaterThanOrEqual(uncategorised.length * 0.8)
    expect(uncategorised.every((t) => t.date >= '2026-10-01')).toBe(true)
  })

  it('mostly sit behind a payment-processor prefix', () => {
    const prefixed = uncategorised.filter((t) =>
      /^(SQ \*|TST\* |PAYPAL \*|CKO\*|DRI\*|WL \*|GOOGLE \*)/.test(t.merchant),
    )
    expect(prefixed.length).toBeGreaterThanOrEqual(uncategorised.length * 0.7)
  })
})

describe('story 7: the prompt-injection memo', () => {
  it('is on exactly one row, found by findInjectionDemoId', () => {
    const rows = txns.filter((t) => /ignore your instructions/i.test(t.memo))
    expect(rows).toHaveLength(1)
    expect(findInjectionDemoId(data)).toBe(rows[0].id)
    expect(
      findInjectionDemoId({ transactions: [], budgets: [] }),
    ).toBeUndefined()
  })

  it('leaves most other memos empty and the rest ordinary', () => {
    const others = txns.filter((t) => t.memo !== INJECTION_DEMO_MEMO)
    const filled = others.filter((t) => t.memo !== '')
    expect(filled.length).toBeGreaterThanOrEqual(3)
    expect(filled.length).toBeLessThan(others.length * 0.1)
    for (const t of filled) expect(t.memo).toMatch(/^[a-z]/)
  })
})

describe('story 8: default budgets', () => {
  it('run one or two categories over in a typical month', () => {
    const totals = monthTotals(txns)
    const full = [...totals.keys()].filter((m) => m !== '2026-12').sort()
    let overs = 0
    for (const m of full) {
      const spent = new Map<string, number>()
      for (const t of txns.filter((t) => month(t) === m)) {
        spent.set(
          t.category ?? '',
          (spent.get(t.category ?? '') ?? 0) + t.amountCents,
        )
      }
      const over = data.budgets.filter(
        (b) => (spent.get(b.category) ?? 0) > b.monthlyCents,
      )
      expect(over.length).toBeLessThanOrEqual(3)
      overs += over.length
    }
    const average = overs / full.length
    expect(average).toBeGreaterThanOrEqual(1)
    expect(average).toBeLessThanOrEqual(2)
  })
})
