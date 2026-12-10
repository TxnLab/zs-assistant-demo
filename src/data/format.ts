// Dates here are formatted with `timeZone: 'UTC'` on a UTC-built Date, so the
// reader's time zone can never move a posting day to its neighbour.

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
})

const monthFormat = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

const dayFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/** `123456` -> `$1,234.56`, `-1200` -> `-$12.00`. */
export function formatCents(cents: number): string {
  const rounded = Math.round(cents)
  // Formatting the absolute value keeps a zero from printing as "-$0.00".
  const text = money.format(Math.abs(rounded) / 100)
  return rounded < 0 ? `-${text}` : text
}

/**
 * `2026-11` -> `November 2026`. Input that is not a `YYYY-MM` month comes back
 * unchanged: a label should degrade, not take the page down.
 */
export function formatMonth(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month)
  if (!m) return month
  const monthIndex = Number(m[2]) - 1
  if (monthIndex < 0 || monthIndex > 11) return month
  return monthFormat.format(new Date(Date.UTC(Number(m[1]), monthIndex, 1)))
}

/** `2026-11-03` -> `Nov 3`. Malformed input comes back unchanged. */
export function formatDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return day
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  // Date.UTC rolls 02-31 into March; a rolled date is not the day we were given.
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return day
  return dayFormat.format(date)
}
