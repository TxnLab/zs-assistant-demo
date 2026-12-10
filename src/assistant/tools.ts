/**
 * The assistant's five tools, which run in the browser. Three read the
 * user's data; two propose a change and wait for the user to approve it
 * (`approvals.ts`) before they touch the store.
 *
 * The model fills in each tool's arguments, so none is trusted. A wrong
 * argument is not an error: the tool answers with a sentence telling the
 * model what to fix, and nothing runs. Only a real failure throws.
 *
 * Merchant names and memos are other people's text. Each one reaches the
 * model through `untrusted`, in a fence the system prompt explains.
 */
import {
  CATEGORIES,
  findDuplicateCharges,
  formatCents,
  formatDay,
  formatMonth,
  searchTransactions,
  spendingSummary,
} from '../data'
import type { Category, Store, Transaction, TransactionFilter } from '../data'
import type { Tool } from '../zs'
import type { Approvals } from './approvals'
import { isoDay } from './context'
import { untrusted } from './untrusted'

export interface ToolDeps {
  store: Store
  approvals: Approvals
  now: () => Date
  /** Told after an approved change, so the page can show what moved. */
  onChanged?: (change: {
    transactionIds?: string[]
    category?: Category
  }) => void
}

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50
const MAX_MERCHANT_GROUPS = 30
const MAX_DUPLICATE_GROUPS = 20
const MAX_IDS = 100
/** Far past any household budget, and small enough that cents stay exact. */
const MAX_DOLLARS = 1_000_000

const DECLINED =
  "The user declined this change. Nothing was changed. Don't propose it again unless they ask."

type Args = Record<string, unknown>

// ---------------------------------------------------------------------------
// Reading arguments

/** What the model got wrong, in words it can act on. Never reaches the user. */
class BadArguments extends Error {}

function bad(message: string): never {
  throw new BadArguments(`Not run: ${message}`)
}

/** Answers a bad argument with its message, so the model can try again. */
function checked(run: Tool['run']): Tool['run'] {
  return async (args, signal) => {
    try {
      return await run(args, signal)
    } catch (err) {
      if (err instanceof BadArguments) return err.message
      throw err
    }
  }
}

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

/** Dollars to whole cents, refusing anything that is not exactly cents. */
function dollarsToCents(v: unknown, key: string): number {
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

function readFilter(args: Args): TransactionFilter {
  const filter: TransactionFilter = {
    text: readText(args, 'text'),
    category: readCategory(args, 'category'),
    from: readDay(args, 'from'),
    to: readDay(args, 'to'),
    minCents: readCents(args, 'min_amount'),
    maxCents: readCents(args, 'max_amount'),
  }
  if (filter.from && filter.to && filter.from > filter.to) {
    bad(`from (${filter.from}) is after to (${filter.to}).`)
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
// Words

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

function idList(ids: readonly string[]): string {
  const head = ids.slice(0, 10).map((id) => id.slice(0, 20))
  const more = ids.length - head.length
  return head.join(', ') + (more > 0 ? ` and ${more} more` : '')
}

const NO_MATCH = 'No transactions match.'

/** An empty answer that asked about days that have not happened yet. */
function futureNote(filter: TransactionFilter, today: string): string {
  return filter.from && filter.from > today
    ? ` Those dates are after today (${today}).`
    : ''
}

// ---------------------------------------------------------------------------
// Labels: the line the chat shows while a tool runs. They get the model's raw
// arguments, before any check, so they must cope with anything.

function oneLine(v: unknown, max = 40): string {
  if (typeof v !== 'string') return ''
  const line = v.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function dayOf(v: unknown): string | null {
  return typeof v === 'string' && isRealDay(v.trim()) ? v.trim() : null
}

/** ", Nov 2026" for a whole month, ", Nov 3 to Nov 9" for a span, or "". */
function rangeLabel(args: Args): string {
  const from = dayOf(args.from)
  const to = dayOf(args.to)
  if (from && to) {
    const [y, m] = from.split('-').map(Number)
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
    const month = from.slice(0, 7)
    if (
      from.endsWith('-01') &&
      to === `${month}-${String(lastDay).padStart(2, '0')}`
    ) {
      // "November 2026" shortened to the way a status line spells it.
      return `, ${formatMonth(month).replace(/^(\w{3})\w*/, '$1')}`
    }
    return `, ${formatDay(from)} to ${formatDay(to)}`
  }
  if (from) return `, since ${formatDay(from)}`
  if (to) return `, up to ${formatDay(to)}`
  return ''
}

const plainDollars = (cents: number) => formatCents(cents).replace(/\.00$/, '')

function categoryOf(v: unknown): string {
  const wanted = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return (
    [...CATEGORIES, 'uncategorised'].find((c) => c.toLowerCase() === wanted) ??
    ''
  )
}

// ---------------------------------------------------------------------------
// Schemas

const CATEGORY_ENUM = [...CATEGORIES, 'uncategorised']

const FILTER_PROPERTIES = {
  text: {
    type: 'string',
    description:
      'Only transactions whose merchant or memo contains this text, ignoring case.',
  },
  category: {
    type: 'string',
    enum: CATEGORY_ENUM,
    description: "A category, or 'uncategorised' for the ones not filed yet.",
  },
  from: {
    type: 'string',
    description: 'First day to include, as YYYY-MM-DD.',
  },
  to: {
    type: 'string',
    description: 'Last day to include, as YYYY-MM-DD.',
  },
  min_amount: {
    type: 'number',
    description:
      'Smallest amount in dollars, by size: a $20 refund counts as 20.',
  },
  max_amount: {
    type: 'number',
    description: 'Largest amount in dollars, by size.',
  },
}

// ---------------------------------------------------------------------------
// The tools

function rowLine(t: Transaction): string {
  const parts = [
    t.id,
    t.date,
    untrusted(t.merchant),
    formatCents(t.amountCents),
    t.category ?? 'uncategorised',
  ]
  const memo = untrusted(t.memo)
  if (memo) parts.push(`memo ${memo}`)
  return parts.join(' | ')
}

const SORTS = ['newest', 'oldest', 'largest'] as const

function readSort(args: Args): (typeof SORTS)[number] {
  const v = args.sort ?? 'newest'
  const sort = SORTS.find((s) => s === v)
  return (
    sort ?? bad(`sort must be one of ${SORTS.join(', ')}; got ${shown(v)}.`)
  )
}

function readLimit(args: Args): number {
  const v = args.limit ?? DEFAULT_LIMIT
  if (
    typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= 1 &&
    v <= MAX_LIMIT
  ) {
    return v
  }
  return bad(
    `limit must be a whole number from 1 to ${MAX_LIMIT}; got ${shown(v)}.`,
  )
}

export function spendingTools(deps: ToolDeps): Tool[] {
  const { store, approvals, now, onChanged } = deps

  const searchTransactionsTool: Tool = {
    name: 'search_transactions',
    description:
      "Find the user's transactions by merchant or memo text, category, dates or amount, and list them with their ids. Use it for any question about individual transactions, and before changing any: the ids for the change tools come from here.",
    parameters: {
      type: 'object',
      properties: {
        ...FILTER_PROPERTIES,
        sort: {
          type: 'string',
          enum: [...SORTS],
          description: 'Order of the rows. Default newest.',
        },
        limit: {
          type: 'integer',
          description: `How many rows to list, 1 to ${MAX_LIMIT}. Default ${DEFAULT_LIMIT}. The first line always gives the full count and total.`,
        },
      },
      required: [],
      additionalProperties: false,
    },
    label(args) {
      const text = oneLine(args.text)
      const category = categoryOf(args.category)
      const what = text
        ? `transactions matching “${text}”`
        : category
          ? `${category} transactions`
          : 'transactions'
      return what + rangeLabel(args)
    },
    run: checked(async (args) => {
      const filter = readFilter(args)
      const sort = readSort(args)
      const limit = readLimit(args)
      const { rows, matched, totalCents } = searchTransactions(
        store.get(),
        filter,
        { sort, limit },
      )
      if (matched === 0) {
        return NO_MATCH + futureNote(filter, isoDay(now()))
      }
      const shownAll = rows.length === matched
      const order = `${sort} first`
      const head = `${plural(matched, 'transaction')} matched, total ${formatCents(totalCents)}. ${
        shownAll
          ? `Showing all ${matched}`
          : `Showing ${rows.length} of ${matched}`
      } (${order}).${shownAll ? '' : ' Narrow the filters, or raise limit, to see others.'}`
      return [head, ...rows.map(rowLine)].join('\n')
    }),
  }

  const spendingSummaryTool: Tool = {
    name: 'spending_summary',
    description:
      'Total up spending, grouped by category, merchant or month, for any dates or filters. Use it for questions of how much, where the money goes, or how a month compares with another.',
    parameters: {
      type: 'object',
      properties: {
        group_by: {
          type: 'string',
          enum: ['category', 'merchant', 'month'],
          description: 'What to total by.',
        },
        ...FILTER_PROPERTIES,
      },
      required: ['group_by'],
      additionalProperties: false,
    },
    label(args) {
      const by = ['category', 'merchant', 'month'].find(
        (g) => g === args.group_by,
      )
      return (by ? `spending by ${by}` : 'spending') + rangeLabel(args)
    },
    run: checked(async (args) => {
      const by = args.group_by
      if (by !== 'category' && by !== 'merchant' && by !== 'month') {
        bad(`group_by must be category, merchant or month; got ${shown(by)}.`)
      }
      const filter = readFilter(args)
      const { groups, totalCents, count } = spendingSummary(store.get(), {
        groupBy: by,
        filter,
      })
      if (count === 0) return NO_MATCH + futureNote(filter, isoDay(now()))
      const head = `Spending by ${by}: ${plural(count, 'transaction')}, total ${formatCents(totalCents)}.`
      const line = (g: (typeof groups)[number]) =>
        `${by === 'merchant' ? untrusted(g.key) : g.key}: ${formatCents(g.totalCents)} (${g.count})`
      if (by !== 'merchant' || groups.length <= MAX_MERCHANT_GROUPS) {
        return [head, ...groups.map(line)].join('\n')
      }
      const rest = groups.slice(MAX_MERCHANT_GROUPS)
      const restCents = rest.reduce((sum, g) => sum + g.totalCents, 0)
      return [
        head,
        ...groups.slice(0, MAX_MERCHANT_GROUPS).map(line),
        `${plural(rest.length, 'more merchant')} not shown, ${formatCents(restCents)} in all. Use search_transactions to look at one.`,
      ].join('\n')
    }),
  }

  const findDuplicatesTool: Tool = {
    name: 'find_duplicate_charges',
    description:
      'Find charges that look made twice: the same merchant, amount and day. Use it when asked about double charges, or to check a month for mistakes.',
    parameters: {
      type: 'object',
      properties: {
        from: FILTER_PROPERTIES.from,
        to: FILTER_PROPERTIES.to,
      },
      required: [],
      additionalProperties: false,
    },
    label: (args) => `duplicate charges${rangeLabel(args)}`,
    run: checked(async (args) => {
      const from = readDay(args, 'from')
      const to = readDay(args, 'to')
      if (from && to && from > to) bad(`from (${from}) is after to (${to}).`)
      const groups = findDuplicateCharges(store.get(), { from, to })
      if (groups.length === 0) {
        return 'No identical charges (same merchant, amount and day) found.'
      }
      const lines = groups.slice(0, MAX_DUPLICATE_GROUPS).map((g) => {
        const ids = g.map((t) => t.id).join(', ')
        return `${g.length} charges of ${formatCents(g[0].amountCents)} at ${untrusted(g[0].merchant)} on ${g[0].date}: ${ids}`
      })
      const more = groups.length - lines.length
      return [
        `${plural(groups.length, 'group')} of identical charges (same merchant, amount and day):`,
        ...lines,
        ...(more > 0 ? [`${plural(more, 'more group')} not shown.`] : []),
      ].join('\n')
    }),
  }

  const setCategoryTool: Tool = {
    name: 'set_category',
    description:
      'Propose filing transactions under a category, or un-filing them. The user sees the rows and approves or declines before anything changes. Look the ids up with search_transactions first, and make one call per category.',
    parameters: {
      type: 'object',
      properties: {
        transaction_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: MAX_IDS,
          description: `Ids like t0042 from search_transactions, up to ${MAX_IDS}.`,
        },
        category: {
          type: 'string',
          enum: CATEGORY_ENUM,
          description:
            "The category to file them under, or 'uncategorised' to un-file them.",
        },
      },
      required: ['transaction_ids', 'category'],
      additionalProperties: false,
    },
    label(args) {
      const n = Array.isArray(args.transaction_ids)
        ? args.transaction_ids.length
        : 0
      const category = categoryOf(args.category)
      const rows = n > 0 ? plural(n, 'transaction') : 'transactions'
      if (!category) return `file ${rows}`
      return category === 'uncategorised'
        ? `un-file ${rows}`
        : `file ${rows} under ${category}`
    },
    run: checked(async (args, signal) => {
      const raw = args.transaction_ids
      if (!Array.isArray(raw) || raw.length === 0) {
        bad('transaction_ids must be a list of at least one id.')
      }
      if (raw.length > MAX_IDS) {
        bad(
          `transaction_ids has ${raw.length} ids; the most is ${MAX_IDS}. Send them in more than one call.`,
        )
      }
      if (!raw.every((id) => typeof id === 'string' && id.trim())) {
        bad('every transaction id must be a non-empty string, like "t0042".')
      }
      const ids = [...new Set((raw as string[]).map((id) => id.trim()))]
      const chosen = readCategory(args, 'category')
      if (chosen === undefined) bad('category is required.')
      const target = chosen === 'uncategorised' ? null : chosen

      const byId = new Map(store.get().transactions.map((t) => [t.id, t]))
      const found = ids.flatMap((id) => byId.get(id) ?? [])
      const unknown = ids.filter((id) => !byId.has(id))
      if (found.length === 0) {
        return `Nothing proposed: none of these ids exist: ${idList(unknown)}. Look the transactions up with search_transactions first.`
      }
      const notFound =
        unknown.length > 0 ? ` Ids not found: ${idList(unknown)}.` : ''
      const where = target ? `filed under ${target}` : 'uncategorised'
      const rows = found.filter((t) => t.category !== target)
      if (rows.length === 0) {
        return `Nothing to change: ${found.length === 1 ? 'that transaction is' : `all ${found.length} are`} already ${where}.${notFound}`
      }

      const approved = await approvals.request(
        {
          kind: 'set_category',
          category: target,
          rows: rows.map((t) => ({
            id: t.id,
            date: t.date,
            merchant: t.merchant,
            amountCents: t.amountCents,
            from: t.category,
          })),
        },
        signal,
      )
      if (!approved) return DECLINED

      // The user may have filed some of these by hand while the card was open.
      const { changed } = store.setCategory(
        rows.map((t) => t.id),
        target,
      )
      if (changed.length === 0) {
        return 'Nothing needed changing: the user had already filed these.'
      }
      onChanged?.({
        transactionIds: changed.map((t) => t.id),
        ...(target && { category: target }),
      })
      const already = found.length - rows.length
      return (
        `Done: ${plural(changed.length, 'transaction')} ${target ? `filed under ${target}` : 'un-filed (now uncategorised)'}.` +
        (already > 0
          ? ` ${already} ${already === 1 ? 'was' : 'were'} already there.`
          : '') +
        notFound
      )
    }),
  }

  const setBudgetTool: Tool = {
    name: 'set_budget',
    description:
      "Propose a category's monthly budget in dollars, or removing it with null. The user approves or declines before anything changes.",
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: [...CATEGORIES],
          description: 'The category whose budget changes.',
        },
        monthly_amount: {
          type: ['number', 'null'],
          description:
            'Dollars per month, like 300 or 29.99. null removes the budget.',
        },
      },
      required: ['category', 'monthly_amount'],
      additionalProperties: false,
    },
    label(args) {
      const category = categoryOf(args.category)
      if (!category || category === 'uncategorised') return 'change a budget'
      const v = args.monthly_amount
      if (v === null) return `remove the ${category} budget`
      if (
        typeof v === 'number' &&
        Number.isFinite(v) &&
        v >= 0 &&
        v <= MAX_DOLLARS
      ) {
        return `set the ${category} budget to ${plainDollars(Math.round(v * 100))}`
      }
      return `change the ${category} budget`
    },
    run: checked(async (args, signal) => {
      const category = readCategory(args, 'category')
      if (category === undefined) bad('category is required.')
      if (category === 'uncategorised') {
        bad('a budget belongs to one of the categories, not to uncategorised.')
      }
      if (args.monthly_amount === undefined) {
        bad(
          'monthly_amount is required: dollars, or null to remove the budget.',
        )
      }
      const to =
        args.monthly_amount === null
          ? null
          : dollarsToCents(args.monthly_amount, 'monthly_amount')
      const from =
        store.get().budgets.find((b) => b.category === category)
          ?.monthlyCents ?? null

      if (from === to) {
        return to === null
          ? `The ${category} budget isn't set, so there is nothing to remove.`
          : `The ${category} budget is already ${formatCents(to)}. Nothing to change.`
      }
      const approved = await approvals.request(
        { kind: 'set_budget', category, from, to },
        signal,
      )
      if (!approved) return DECLINED

      store.setBudget(category, to)
      onChanged?.({ category })
      return to === null
        ? `Done: the ${category} budget is removed.`
        : `Done: the ${category} budget is now ${formatCents(to)} a month.`
    }),
  }

  return [
    searchTransactionsTool,
    spendingSummaryTool,
    findDuplicatesTool,
    setCategoryTool,
    setBudgetTool,
  ]
}
