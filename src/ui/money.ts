/** Turning what a person types into the whole cents the store keeps. */

export type ParsedDollars =
  { ok: true; cents: number } | { ok: false; error: string }

// "750", "$750", "1,200", "1200.5", "$1,200.50". Commas must group thousands
// properly, so "1,20" is a typo rather than 120 or 1.20.
const DOLLARS = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{0,2}))?$/

/** A budget tops out here; anything larger is almost certainly a typo. */
export const MAX_BUDGET_CENTS = 100_000_000

export function parseDollars(text: string): ParsedDollars {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { ok: false, error: 'Enter an amount, or remove the budget.' }
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'A budget can’t be negative.' }
  }
  const m = DOLLARS.exec(trimmed)
  if (!m) {
    return { ok: false, error: 'Use dollars and cents, like 250 or 250.50.' }
  }
  const whole = Number(m[1].replaceAll(',', ''))
  const fraction = Number((m[2] ?? '').padEnd(2, '0'))
  const cents = whole * 100 + fraction
  if (cents > MAX_BUDGET_CENTS) {
    return { ok: false, error: 'Keep it under $1,000,000.' }
  }
  return { ok: true, cents }
}

/** Cents as an editable dollar string: 75000 -> "750", 12345 -> "123.45". */
export function centsToInput(cents: number): string {
  const whole = Math.trunc(cents / 100)
  const rest = Math.abs(cents % 100)
  return rest === 0
    ? String(whole)
    : `${whole}.${String(rest).padStart(2, '0')}`
}
