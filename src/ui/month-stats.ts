/** The month arithmetic the summary needs, kept pure so it can be tested alone. */
import { searchTransactions, spendingSummary } from '../data'
import type { SpendingData } from '../data'

const pad = (n: number) => String(n).padStart(2, '0')

/** The local calendar month `date` falls in, `YYYY-MM`. */
export function monthKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`
}

export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`
}

/**
 * Every day of `month`, as a filter. `-31` is safe for short months because
 * dates compare as strings.
 */
export function monthRange(month: string): { from: string; to: string } {
  return { from: `${month}-01`, to: `${month}-31` }
}

export interface MonthComparison {
  /** The month compared against, `YYYY-MM`. */
  month: string
  /**
   * Set while `month` is still under way: the previous month is then counted
   * only through this day, so ten days are not measured against thirty.
   */
  throughDay: number | null
  totalCents: number
  /** This month minus the previous one: positive means more was spent. */
  deltaCents: number
}

export function compareWithPrevious(
  data: SpendingData,
  month: string,
  totalCents: number,
  now: Date,
): MonthComparison | null {
  const prev = previousMonth(month)
  const hasPrev = data.transactions.some((t) => t.date.startsWith(`${prev}-`))
  if (!hasPrev) return null
  const throughDay = monthKey(now) === month ? now.getDate() : null
  const { from, to } = monthRange(prev)
  const prevTotal = spendingSummary(data, {
    groupBy: 'month',
    filter: { from, to: throughDay ? `${prev}-${pad(throughDay)}` : to },
  }).totalCents
  return {
    month: prev,
    throughDay,
    totalCents: prevTotal,
    deltaCents: totalCents - prevTotal,
  }
}

/** Uncategorised rows' count and total; `monthOverview` reports only the count. */
export function uncategorisedIn(
  data: SpendingData,
  month: string,
): { count: number; totalCents: number } {
  const r = searchTransactions(data, {
    ...monthRange(month),
    category: 'uncategorised',
  })
  return { count: r.matched, totalCents: r.totalCents }
}
