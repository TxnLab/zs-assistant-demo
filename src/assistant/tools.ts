/**
 * The assistant's five tools, which run in the browser. Three read the
 * user's data; two propose a change and wait for the user to approve it
 * (`approvals.ts`) before they touch the store.
 *
 * The model fills in each tool's arguments, so none is trusted
 * (`tool-args.ts`). A wrong argument is not an error: the tool answers with a
 * sentence telling the model what to fix, and nothing runs. Only a real
 * failure throws.
 *
 * Merchant names and memos are other people's text. Each one reaches the
 * model through `untrusted`, in a fence the system prompt explains.
 */
import {
  CATEGORIES,
  UNCATEGORISED_LABEL,
  findDuplicateCharges,
  formatCents,
  formatDay,
  searchTransactions,
  spendingSummary,
} from '../data'
import type { Category, Store, Transaction } from '../data'
import type { Tool } from '../zs'
import type { Approvals } from './approvals'
import { isoDay } from './context'
import {
  type Args,
  BadArguments,
  DEFAULT_LIMIT,
  GROUP_BYS,
  MAX_IDS,
  MAX_LIMIT,
  SORTS,
  duplicatesArgs,
  searchArgs,
  setBudgetArgs,
  setCategoryArgs,
  summaryArgs,
} from './tool-args'
import { untrusted } from './untrusted'

export interface ToolDeps {
  store: Store
  approvals: Approvals
  now: () => Date
  /**
   * Told after an approved change, so the page can show what moved:
   * `categories` lists every category whose totals changed, the ones rows
   * left included.
   */
  onChanged?: (change: {
    transactionIds?: string[]
    categories?: (Category | 'uncategorised')[]
  }) => void
}

/** The most groups one summary lists, and duplicate groups one answer lists. */
const MAX_GROUPS = 30
const MAX_DUPLICATE_GROUPS = 20

const DECLINED =
  "The user declined this change. Nothing was changed. Don't propose it again unless they ask."

/**
 * A tool whose arguments are read once by `parse`. The label is built from
 * the same reading, or is `otherwise` when the arguments are bad, since it
 * is shown before the tool runs. Bad arguments come back to the model as the
 * tool's result.
 */
function tool<A>(spec: {
  name: string
  description: string
  parameters: Record<string, unknown>
  parse: (args: Args) => A
  label: (a: A) => string
  otherwise: string
  run: (a: A, signal?: AbortSignal) => Promise<string>
}): Tool {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    label(args) {
      try {
        return spec.label(spec.parse(args))
      } catch {
        return spec.otherwise
      }
    },
    async run(args, signal) {
      let a: A
      try {
        a = spec.parse(args)
      } catch (err) {
        if (err instanceof BadArguments) return err.message
        throw err
      }
      return spec.run(a, signal)
    },
  }
}

// ---------------------------------------------------------------------------
// Words

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** The model's text, kept short and on one line for a label. */
function short(text: string, max = 40): string {
  const line = text.replace(/\s+/g, ' ')
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** ", Nov 3 to Nov 9", ", since Nov 3", ", up to Nov 9", or "". */
function rangeLabel({ from, to }: { from?: string; to?: string }): string {
  if (from && to) return `, ${formatDay(from)} to ${formatDay(to)}`
  if (from) return `, since ${formatDay(from)}`
  if (to) return `, up to ${formatDay(to)}`
  return ''
}

function idList(ids: readonly string[]): string {
  const head = ids.slice(0, 10).map((id) => id.slice(0, 20))
  const more = ids.length - head.length
  return head.join(', ') + (more > 0 ? ` and ${more} more` : '')
}

const NO_MATCH = 'No transactions match.'

/** An empty answer that asked about days that have not happened yet. */
function futureNote(filter: { from?: string }, today: string): string {
  return filter.from && filter.from > today
    ? ` Those dates are after today (${today}).`
    : ''
}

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

export function spendingTools(deps: ToolDeps): Tool[] {
  const { store, approvals, now, onChanged } = deps
  const today = () => isoDay(now())

  const searchTransactionsTool = tool({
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
    parse: searchArgs,
    label({ filter }) {
      const category =
        filter.category === 'uncategorised'
          ? UNCATEGORISED_LABEL
          : filter.category
      const what = filter.text
        ? `Transactions matching “${short(filter.text)}”`
        : category
          ? `${category} transactions`
          : 'Transactions'
      return what + rangeLabel(filter)
    },
    otherwise: 'Transactions',
    async run({ filter, sort, limit }) {
      const { rows, matched, totalCents } = searchTransactions(
        store.get(),
        filter,
        { sort, limit },
      )
      if (matched === 0) return NO_MATCH + futureNote(filter, today())
      const shownAll = rows.length === matched
      const head = `${plural(matched, 'transaction')} matched, total ${formatCents(totalCents)}. ${
        shownAll
          ? `Showing all ${matched}`
          : `Showing ${rows.length} of ${matched}`
      } (${sort} first).${shownAll ? '' : ' Narrow the filters, or raise limit, to see others.'}`
      return [head, ...rows.map(rowLine)].join('\n')
    },
  })

  const spendingSummaryTool = tool({
    name: 'spending_summary',
    description:
      'Total up spending, grouped by category, merchant or month, for any dates or filters. Use it for questions of how much, where the money goes, or how a month compares with another.',
    parameters: {
      type: 'object',
      properties: {
        group_by: {
          type: 'string',
          enum: [...GROUP_BYS],
          description: 'What to total by.',
        },
        ...FILTER_PROPERTIES,
      },
      required: ['group_by'],
      additionalProperties: false,
    },
    parse: summaryArgs,
    label: ({ groupBy, filter }) =>
      `Spending by ${groupBy}${rangeLabel(filter)}`,
    otherwise: 'Spending',
    async run({ groupBy, filter }) {
      const { groups, totalCents, count } = spendingSummary(store.get(), {
        groupBy,
        filter,
      })
      if (count === 0) return NO_MATCH + futureNote(filter, today())
      const head = `Spending by ${groupBy}: ${plural(count, 'transaction')}, total ${formatCents(totalCents)}.`
      const line = (g: (typeof groups)[number]) =>
        `${groupBy === 'merchant' ? untrusted(g.key) : g.key}: ${formatCents(g.totalCents)} (${g.count})`
      const rest = groups.slice(MAX_GROUPS)
      const restCents = rest.reduce((sum, g) => sum + g.totalCents, 0)
      return [
        head,
        ...groups.slice(0, MAX_GROUPS).map(line),
        ...(rest.length > 0
          ? [
              `${plural(rest.length, 'more group')} not shown, ${formatCents(restCents)} in all. Narrow the dates or filters to see them.`,
            ]
          : []),
      ].join('\n')
    },
  })

  const findDuplicatesTool = tool({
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
    parse: duplicatesArgs,
    label: (range) => `Duplicate charges${rangeLabel(range)}`,
    otherwise: 'Duplicate charges',
    async run(range) {
      const groups = findDuplicateCharges(store.get(), range)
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
    },
  })

  const setCategoryTool = tool({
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
    parse: setCategoryArgs,
    label: ({ ids, category }) =>
      category
        ? `File ${plural(ids.length, 'transaction')} under ${category}`
        : `Un-file ${plural(ids.length, 'transaction')}`,
    otherwise: 'File transactions',
    async run({ ids, category: target }, signal) {
      const byId = new Map(store.get().transactions.map((t) => [t.id, t]))
      const found = ids.flatMap((id) => byId.get(id) ?? [])
      const unknown = ids.filter((id) => !byId.has(id))
      if (found.length === 0) {
        return `Nothing proposed: none of these ids exist: ${idList(unknown)}. Look the transactions up with search_transactions first.`
      }
      const notFound =
        unknown.length > 0 ? ` Ids not found: ${idList(unknown)}.` : ''
      const where = target ? `filed under ${target}` : 'uncategorised'
      const rows = found
        .filter((t) => t.category !== target)
        .map((t) => ({
          id: t.id,
          date: t.date,
          merchant: t.merchant,
          amountCents: t.amountCents,
          from: t.category,
        }))
      if (rows.length === 0) {
        return `Nothing to change: ${found.length === 1 ? 'that transaction is' : `all ${found.length} are`} already ${where}.${notFound}`
      }

      const approved = await approvals.request(
        { kind: 'set_category', category: target, rows },
        signal,
      )
      if (!approved) return DECLINED

      // The approval is for the rows as the card showed them. While it was
      // open the user may have filed some by hand, or reset the data, after
      // which an id can name another transaction. Only rows still exactly as
      // shown are filed.
      const current = new Map(store.get().transactions.map((t) => [t.id, t]))
      const still = rows.filter((r) => {
        const t = current.get(r.id)
        return (
          t !== undefined &&
          t.date === r.date &&
          t.merchant === r.merchant &&
          t.amountCents === r.amountCents &&
          t.category === r.from
        )
      })
      const { changed } = store.setCategory(
        still.map((r) => r.id),
        target,
      )
      const leftAlone = rows.length - changed.length
      const leftNote =
        leftAlone > 0
          ? `${plural(leftAlone, 'transaction')} changed since you asked and ${leftAlone === 1 ? 'was' : 'were'} left alone.`
          : ''
      if (changed.length === 0) return `Nothing changed: ${leftNote}${notFound}`

      const moved = new Set([target, ...still.map((r) => r.from)])
      onChanged?.({
        transactionIds: changed.map((t) => t.id),
        categories: [...moved].map((c) => c ?? 'uncategorised'),
      })
      const already = found.length - rows.length
      return (
        [
          `Done: ${plural(changed.length, 'transaction')} ${target ? `filed under ${target}` : 'un-filed (now uncategorised)'}.`,
          ...(already > 0
            ? [`${already} ${already === 1 ? 'was' : 'were'} already there.`]
            : []),
          ...(leftNote ? [leftNote] : []),
        ].join(' ') + notFound
      )
    },
  })

  const setBudgetTool = tool({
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
    parse: setBudgetArgs,
    label: ({ category, cents }) =>
      cents === null
        ? `Remove the ${category} budget`
        : `Set the ${category} budget to ${formatCents(cents).replace(/\.00$/, '')}`,
    otherwise: 'Change a budget',
    async run({ category, cents: to }, signal) {
      const budgetNow = () =>
        store.get().budgets.find((b) => b.category === category)
          ?.monthlyCents ?? null
      const from = budgetNow()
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

      // The approval is for the change the card showed, from `from`.
      const current = budgetNow()
      if (current !== from) {
        return `Nothing changed: the ${category} budget was changed to ${current === null ? 'none' : formatCents(current)} while the user was deciding.`
      }
      store.setBudget(category, to)
      onChanged?.({ categories: [category] })
      return to === null
        ? `Done: the ${category} budget is removed.`
        : `Done: the ${category} budget is now ${formatCents(to)} a month.`
    },
  })

  return [
    searchTransactionsTool,
    spendingSummaryTool,
    findDuplicatesTool,
    setCategoryTool,
    setBudgetTool,
  ]
}
