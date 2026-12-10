import { CATEGORIES } from './types'
import type { Category, SpendingData, Transaction } from './types'

export interface TransactionFilter {
  /** Matches merchant or memo, case-insensitive substring. */
  text?: string
  category?: Category | 'uncategorised'
  /** Inclusive, `YYYY-MM-DD`. */
  from?: string
  to?: string
  /** Inclusive, on the absolute amount in cents. */
  minCents?: number
  maxCents?: number
}

export const UNCATEGORISED_LABEL = 'Uncategorised'

// Dates are compared as strings: `YYYY-MM-DD` sorts the way the days do, and it
// keeps a time zone out of every comparison.
function matches(t: Transaction, f: TransactionFilter): boolean {
  if (f.text) {
    const needle = f.text.toLowerCase()
    if (
      !t.merchant.toLowerCase().includes(needle) &&
      !t.memo.toLowerCase().includes(needle)
    ) {
      return false
    }
  }
  if (f.category !== undefined) {
    const want = f.category === 'uncategorised' ? null : f.category
    if (t.category !== want) return false
  }
  if (f.from !== undefined && t.date < f.from) return false
  if (f.to !== undefined && t.date > f.to) return false
  const abs = Math.abs(t.amountCents)
  if (f.minCents !== undefined && abs < f.minCents) return false
  if (f.maxCents !== undefined && abs > f.maxCents) return false
  return true
}

function filtered(data: SpendingData, filter?: TransactionFilter) {
  return filter
    ? data.transactions.filter((t) => matches(t, filter))
    : [...data.transactions]
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function searchTransactions(
  data: SpendingData,
  filter: TransactionFilter,
  opts: { limit?: number; sort?: 'newest' | 'oldest' | 'largest' } = {},
): { rows: Transaction[]; matched: number; totalCents: number } {
  const all = filtered(data, filter)
  const sort = opts.sort ?? 'newest'
  // The id breaks ties so the same question always lists rows in one order.
  all.sort((a, b) => {
    if (sort === 'largest') {
      const d = Math.abs(b.amountCents) - Math.abs(a.amountCents)
      return d !== 0 ? d : compareText(a.id, b.id)
    }
    const d = compareText(a.date, b.date) || compareText(a.id, b.id)
    return sort === 'oldest' ? d : -d
  })
  const limit =
    opts.limit === undefined ? all.length : Math.max(0, Math.floor(opts.limit))
  return {
    rows: all.slice(0, limit),
    matched: all.length,
    totalCents: all.reduce((sum, t) => sum + t.amountCents, 0),
  }
}

export function spendingSummary(
  data: SpendingData,
  opts: {
    groupBy: 'category' | 'merchant' | 'month'
    filter?: TransactionFilter
  },
): {
  groups: { key: string; totalCents: number; count: number }[]
  totalCents: number
  count: number
} {
  const rows = filtered(data, opts.filter)
  const groups = new Map<
    string,
    { key: string; totalCents: number; count: number }
  >()
  let totalCents = 0
  for (const t of rows) {
    const key =
      opts.groupBy === 'category'
        ? (t.category ?? UNCATEGORISED_LABEL)
        : opts.groupBy === 'merchant'
          ? t.merchant
          : t.date.slice(0, 7)
    let g = groups.get(key)
    if (!g) {
      g = { key, totalCents: 0, count: 0 }
      groups.set(key, g)
    }
    g.totalCents += t.amountCents
    g.count += 1
    totalCents += t.amountCents
  }
  const list = [...groups.values()]
  list.sort(
    opts.groupBy === 'month'
      ? (a, b) => compareText(a.key, b.key)
      : (a, b) => b.totalCents - a.totalCents || compareText(a.key, b.key),
  )
  return { groups: list, totalCents, count: rows.length }
}

export function monthOverview(
  data: SpendingData,
  month: string,
): {
  month: string
  totalCents: number
  count: number
  uncategorised: number
  byCategory: {
    category: Category
    totalCents: number
    count: number
    budgetCents: number | null
  }[]
} {
  const rows = data.transactions.filter((t) => t.date.startsWith(`${month}-`))
  const budgets = new Map(data.budgets.map((b) => [b.category, b.monthlyCents]))
  const spent = new Map<Category, { totalCents: number; count: number }>()
  let totalCents = 0
  let uncategorised = 0
  for (const t of rows) {
    totalCents += t.amountCents
    if (t.category === null) {
      uncategorised += 1
      continue
    }
    const s = spent.get(t.category) ?? { totalCents: 0, count: 0 }
    s.totalCents += t.amountCents
    s.count += 1
    spent.set(t.category, s)
  }
  const byCategory = CATEGORIES.filter(
    (c) => spent.has(c) || budgets.has(c),
  ).map((category) => ({
    category,
    totalCents: spent.get(category)?.totalCents ?? 0,
    count: spent.get(category)?.count ?? 0,
    budgetCents: budgets.get(category) ?? null,
  }))
  // CATEGORIES order is the tie-break, since sort is stable.
  byCategory.sort((a, b) => b.totalCents - a.totalCents)
  return { month, totalCents, count: rows.length, uncategorised, byCategory }
}

export function monthsWithData(data: SpendingData): string[] {
  const months = new Set(data.transactions.map((t) => t.date.slice(0, 7)))
  return [...months].sort().reverse()
}

export function findDuplicateCharges(
  data: SpendingData,
  filter?: TransactionFilter,
): Transaction[][] {
  const groups = new Map<string, Transaction[]>()
  for (const t of filtered(data, filter)) {
    const key = JSON.stringify([t.merchant, t.amountCents, t.date])
    const g = groups.get(key)
    if (g) g.push(t)
    else groups.set(key, [t])
  }
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => compareText(a.id, b.id)))
    .sort(
      (a, b) =>
        compareText(b[0].date, a[0].date) || compareText(a[0].id, b[0].id),
    )
}
