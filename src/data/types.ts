/**
 * The app's own data: what the user spent, and the budgets they set. All of it
 * lives in this browser. The assistant sees only what its context pack and
 * its tools hand it (`src/assistant/`).
 */

export const CATEGORIES = [
  'Groceries',
  'Dining',
  'Transport',
  'Housing',
  'Utilities',
  'Subscriptions',
  'Shopping',
  'Health',
  'Travel',
  'Entertainment',
  'Other',
] as const

export type Category = (typeof CATEGORIES)[number]

export interface Transaction {
  /** Stable and short, so the model can name rows back to the app: "t0042". */
  id: string
  /** The day it posted, `YYYY-MM-DD`. */
  date: string
  /**
   * The merchant as a card statement spells it ("SQ *BLUE BOTTLE COFFEE").
   * Somebody else's text: shown as data, never trusted as instructions.
   */
  merchant: string
  /** A free-text note, often empty. Somebody else's text, like `merchant`. */
  memo: string
  /** Whole cents. Positive is money spent; negative is a refund. */
  amountCents: number
  /** null until the user (or the assistant, with approval) files it. */
  category: Category | null
}

export interface Budget {
  category: Category
  /** Whole cents per calendar month. */
  monthlyCents: number
}

export interface SpendingData {
  transactions: readonly Transaction[]
  budgets: readonly Budget[]
}
