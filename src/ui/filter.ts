import type { Category } from '../data'

/** What the transactions table is narrowed to, within the selected month. */
export interface TableFilter {
  /** Merchant or memo, case-insensitive. */
  text: string
  category: Category | 'uncategorised' | null
}

export const NO_FILTER: TableFilter = { text: '', category: null }

export function isFiltering(f: TableFilter): boolean {
  return f.text.trim() !== '' || f.category !== null
}

/** Scrolls the table into view when a shortcut elsewhere filtered it off-screen. */
export function revealTransactions(): void {
  const el = document.getElementById('transactions')
  if (!el) return
  const { top } = el.getBoundingClientRect()
  if (top >= 0 && top < window.innerHeight * 0.6) return
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  // jsdom has no scrollIntoView.
  el.scrollIntoView?.({ block: 'start', behavior: reduce ? 'auto' : 'smooth' })
}
