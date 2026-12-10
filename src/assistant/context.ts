/**
 * What the model is told before it calls any tool: a summary of the month on
 * screen, built at the moment a question is asked so it is never stale. No
 * individual transactions go in. That is what the tools are for, and it keeps
 * every question's fixed cost small. Because no merchant or memo is in it,
 * nothing here needs fencing.
 */
import {
  CATEGORIES,
  formatCents,
  formatMonth,
  monthOverview,
  monthsWithData,
  searchTransactions,
} from '../data'
import type { SpendingData } from '../data'

/** Today as `YYYY-MM-DD` in the user's own calendar. */
export function isoDay(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}

function weekday(day: string): string {
  // Built in UTC and read in UTC, so the reader's time zone cannot move it.
  const [y, m, d] = day.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)))
}

function previousMonth(month: string): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month)
  if (!m) return null
  const index = Number(m[1]) * 12 + Number(m[2]) - 2
  const year = Math.floor(index / 12)
  return `${year}-${String((index % 12) + 1).padStart(2, '0')}`
}

function budgetNote(spent: number, budget: number | null): string {
  if (budget === null) return 'no budget'
  const gap = spent - budget
  if (gap > 0)
    return `budget ${formatCents(budget)}, over by ${formatCents(gap)}`
  if (gap < 0) {
    return `budget ${formatCents(budget)}, under by ${formatCents(-gap)}`
  }
  return `budget ${formatCents(budget)}, exactly on it`
}

export function contextPack(
  data: SpendingData,
  month: string,
  now: Date,
): string {
  const today = isoDay(now)
  const months = monthsWithData(data)
  const overview = monthOverview(data, month)
  // monthOverview counts the uncategorised rows but leaves their total out.
  // Days are compared as text, so "-31" is the end of any month.
  const uncategorised = searchTransactions(data, {
    category: 'uncategorised',
    from: `${month}-01`,
    to: `${month}-31`,
  })

  const lines = [
    `Today: ${today} (${weekday(today)}).`,
    months.length > 0
      ? `The data covers ${formatMonth(months[months.length - 1])} to ${formatMonth(months[0])}.`
      : 'The data is empty.',
    `Categories: ${CATEGORIES.join(', ')}.`,
    '',
    `Month on screen: ${formatMonth(month)}${month === today.slice(0, 7) ? ' (still in progress)' : ''}`,
    `Total spent ${formatCents(overview.totalCents)} in ${overview.count} transactions.`,
    `Uncategorised: ${overview.uncategorised} transactions, ${formatCents(uncategorised.totalCents)}.`,
  ]

  if (overview.byCategory.length > 0) {
    lines.push('By category (the uncategorised are not in these):')
    for (const c of overview.byCategory) {
      lines.push(
        `- ${c.category}: ${formatCents(c.totalCents)} in ${c.count}, ${budgetNote(c.totalCents, c.budgetCents)}`,
      )
    }
  }

  const before = previousMonth(month)
  if (before && months.includes(before)) {
    const prev = monthOverview(data, before)
    lines.push(
      `Previous month, ${formatMonth(before)}: ${formatCents(prev.totalCents)} in ${prev.count} transactions.`,
    )
  } else if (before) {
    lines.push(`Previous month, ${formatMonth(before)}: no data.`)
  }
  return lines.join('\n')
}
