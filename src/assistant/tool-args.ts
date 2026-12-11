/**
 * Reading the arguments the model sent to a tool. The model fills them in, so
 * none is trusted: each tool's arguments are read once, here, into typed
 * values, or refused with BadArguments, whose message tells the model what to
 * fix. The tool loop hands that message to the model and logs the call.
 */
import { CATEGORIES } from '../data'
import type { Category, TransactionFilter } from '../data'

export type Args = Record<string, unknown>

/** What the model got wrong, in words it can act on. Never reaches the user. */
export class BadArguments extends Error {
  name = 'BadArguments'
}

function bad(message: string): never {
  throw new BadArguments(`Not run: ${message}`)
}

export const MAX_LIMIT = 50
export const DEFAULT_LIMIT = 20
export const MAX_IDS = 100
/** Far past any household budget, and small enough that cents stay exact. */
const MAX_DOLLARS = 1_000_000

export const SORTS = ['newest', 'oldest', 'largest'] as const
export type Sort = (typeof SORTS)[number]

export const GROUP_BYS = ['category', 'merchant', 'month'] as const
export type GroupBy = (typeof GROUP_BYS)[number]

/** A value the model sent, for an error message: short and quoted. */
function shown(v: unknown): string {
  return typeof v === 'string' ? JSON.stringify(v.slice(0, 40)) : typeof v
}

const none = (v: unknown) => v === undefined || v === null

function readText(args: Args, key: string): string | undefined {
  const v = args[key]
  if (none(v)) return undefined
  if (typeof v !== 'string') return bad(`${key} must be text.`)
  return v.trim() || undefined
}

function readCategory(
  args: Args,
  key: string,
): Category | 'uncategorised' | undefined {
  const v = args[key]
  if (none(v)) return undefined
  const wanted = typeof v === 'string' ? v.trim().toLowerCase() : ''
  const found = [...CATEGORIES, 'uncategorised' as const].find(
    (c) => c.toLowerCase() === wanted,
  )
  if (found) return found
  return bad(
    `${key} must be one of ${CATEGORIES.join(', ')}, or uncategorised; got ${shown(v)}.`,
  )
}

function isRealDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  // Date.UTC rolls 02-31 over into March; a day that moved was not real.
  const date = new Date(Date.UTC(y, mo - 1, d))
  return date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
}

function readDay(args: Args, key: string): string | undefined {
  const v = args[key]
  if (none(v)) return undefined
  if (typeof v === 'string' && isRealDay(v.trim())) return v.trim()
  return bad(`${key} must be a real date like 2026-11-30; got ${shown(v)}.`)
}

/**
 * A dollar amount the model wrote as text: "1", "1.00", "$1.00", "1,200.50".
 * Some models send numbers as strings whatever the schema says. Anything
 * else, a sign or a word included, is not plainly a number.
 */
const DOLLARS_TEXT = /^\$?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/

/** A whole number the model wrote as text: "5". */
const WHOLE_TEXT = /^\d+$/

/** Dollars to whole cents, refusing anything that is not exactly cents. */
function dollarsToCents(raw: unknown, key: string): number {
  const v =
    typeof raw === 'string' && DOLLARS_TEXT.test(raw.trim())
      ? Number(raw.trim().replace(/[$,]/g, ''))
      : raw
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    return bad(
      `${key} must be a number of dollars, like 29.99; got ${shown(v)}.`,
    )
  }
  if (v < 0) return bad(`${key} can't be negative.`)
  if (v > MAX_DOLLARS) return bad(`${key} can't be more than $1,000,000.`)
  const scaled = v * 100
  const cents = Math.round(scaled)
  // 29.99 * 100 is 2998.9999999999995, so "whole cents" allows a hair of
  // float noise, but 19.999 (a tenth of a cent off) is a real third decimal.
  if (Math.abs(scaled - cents) > 1e-6) {
    return bad(
      `${key} has more than 2 decimal places; use dollars and cents, like 29.99.`,
    )
  }
  // `|| 0` turns a -0 into 0.
  return cents || 0
}

function readCents(args: Args, key: string): number | undefined {
  return none(args[key]) ? undefined : dollarsToCents(args[key], key)
}

function readDays(args: Args): { from?: string; to?: string } {
  const from = readDay(args, 'from')
  const to = readDay(args, 'to')
  if (from && to && from > to) bad(`from (${from}) is after to (${to}).`)
  return { from, to }
}

function readFilter(args: Args): TransactionFilter {
  const filter: TransactionFilter = {
    text: readText(args, 'text'),
    category: readCategory(args, 'category'),
    ...readDays(args),
    minCents: readCents(args, 'min_amount'),
    maxCents: readCents(args, 'max_amount'),
  }
  if (
    filter.minCents !== undefined &&
    filter.maxCents !== undefined &&
    filter.minCents > filter.maxCents
  ) {
    bad('min_amount is more than max_amount.')
  }
  return filter
}

// ---------------------------------------------------------------------------
// Each tool's arguments

export function searchArgs(args: Args): {
  filter: TransactionFilter
  sort: Sort
  limit: number
} {
  const filter = readFilter(args)
  const sortArg = args.sort ?? 'newest'
  const sort =
    SORTS.find((s) => s === sortArg) ??
    bad(`sort must be one of ${SORTS.join(', ')}; got ${shown(sortArg)}.`)
  const rawLimit = args.limit ?? DEFAULT_LIMIT
  const limit =
    typeof rawLimit === 'string' && WHOLE_TEXT.test(rawLimit.trim())
      ? Number(rawLimit.trim())
      : rawLimit
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    bad(
      `limit must be a whole number from 1 to ${MAX_LIMIT}; got ${shown(limit)}.`,
    )
  }
  return { filter, sort, limit }
}

export function summaryArgs(args: Args): {
  groupBy: GroupBy
  filter: TransactionFilter
} {
  const groupBy =
    GROUP_BYS.find((g) => g === args.group_by) ??
    bad(
      `group_by must be category, merchant or month; got ${shown(args.group_by)}.`,
    )
  return { groupBy, filter: readFilter(args) }
}

export function duplicatesArgs(args: Args): { from?: string; to?: string } {
  return readDays(args)
}

export function setCategoryArgs(args: Args): {
  /** Trimmed, each once. */
  ids: string[]
  /** null un-files them. */
  category: Category | null
} {
  const raw = args.transaction_ids
  if (!Array.isArray(raw) || raw.length === 0) {
    bad('transaction_ids must be a list of at least one id.')
  }
  if (raw.length > MAX_IDS) {
    bad(
      `transaction_ids has ${raw.length} ids; the most is ${MAX_IDS}. Send them in more than one call.`,
    )
  }
  const ids = raw.map((id) =>
    typeof id === 'string' && id.trim()
      ? id.trim()
      : bad('every transaction id must be a non-empty string, like "t0042".'),
  )
  const category =
    readCategory(args, 'category') ?? bad('category is required.')
  return {
    ids: [...new Set(ids)],
    category: category === 'uncategorised' ? null : category,
  }
}

export function setBudgetArgs(args: Args): {
  category: Category
  /** Cents a month; null removes the budget. */
  cents: number | null
} {
  const category =
    readCategory(args, 'category') ?? bad('category is required.')
  if (category === 'uncategorised') {
    bad('a budget belongs to one of the categories, not to uncategorised.')
  }
  const amount = args.monthly_amount
  if (amount === undefined) {
    bad('monthly_amount is required: dollars, or null to remove the budget.')
  }
  return {
    category,
    cents: amount === null ? null : dollarsToCents(amount, 'monthly_amount'),
  }
}
