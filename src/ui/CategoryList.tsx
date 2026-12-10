import { useMemo, useRef, useState } from 'react'
import { UNCATEGORISED_LABEL, formatCents, monthOverview } from '../data'
import type { Category, SpendingData } from '../data'
import { BudgetEditor } from './BudgetEditor'
import { categoryKey, useHighlighted } from './highlight'
import { AlertIcon } from './icons'
import { uncategorisedIn } from './month-stats'

type Entry = ReturnType<typeof monthOverview>['byCategory'][number]

export function CategoryList({
  data,
  month,
  selected,
  onSelect,
}: {
  data: SpendingData
  month: string
  selected: Category | 'uncategorised' | null
  /** Called with the category to filter the table to, or null to stop. */
  onSelect: (category: Category | 'uncategorised' | null) => void
}) {
  const overview = useMemo(() => monthOverview(data, month), [data, month])
  const uncategorised = useMemo(
    () => uncategorisedIn(data, month),
    [data, month],
  )
  const base = overview.totalCents
  const toggle = (c: Category | 'uncategorised') =>
    onSelect(selected === c ? null : c)

  return (
    <section className="categories" aria-labelledby="categories-title">
      <div className="section-head">
        <h2 className="section-title" id="categories-title">
          Categories
        </h2>
        <span className="section-hint">Budgets are per month</span>
      </div>
      {overview.byCategory.length === 0 && uncategorised.count === 0 ? (
        <p className="empty">Nothing spent this month.</p>
      ) : (
        <ul className="category-list" aria-labelledby="categories-title">
          {overview.byCategory.map((entry) => (
            <CategoryRow
              key={entry.category}
              entry={entry}
              shareBase={base}
              active={selected === entry.category}
              onToggle={() => toggle(entry.category)}
            />
          ))}
          {uncategorised.count > 0 && (
            <UncategorisedRow
              count={uncategorised.count}
              totalCents={uncategorised.totalCents}
              shareBase={base}
              active={selected === 'uncategorised'}
              onToggle={() => toggle('uncategorised')}
            />
          )}
        </ul>
      )}
    </section>
  )
}

function share(totalCents: number, base: number): string | null {
  if (base <= 0 || totalCents <= 0) return null
  const pct = (totalCents / base) * 100
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`
}

function CategoryRow({
  entry,
  shareBase,
  active,
  onToggle,
}: {
  entry: Entry
  shareBase: number
  active: boolean
  onToggle: () => void
}) {
  const { category, totalCents, count, budgetCents } = entry
  const changed = useHighlighted(categoryKey(category))
  const [editing, setEditing] = useState(false)
  // The edit button unmounts while the form is open; this asks for focus to
  // land back on it once it returns.
  const refocusEdit = useRef(false)
  const over = budgetCents !== null && totalCents > budgetCents
  const pct = share(totalCents, shareBase)

  return (
    <li
      className={[
        'category',
        over && 'is-over',
        active && 'is-active',
        changed && 'is-changed',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="category-line">
        <button
          type="button"
          className="category-name"
          aria-pressed={active}
          onClick={onToggle}
        >
          {category}
          <span className="sr-only">
            , {count} transaction{count === 1 ? '' : 's'}
          </span>
        </button>
        {pct && <span className="category-share">{pct}</span>}
        <span className="category-total">{formatCents(totalCents)}</span>
      </div>

      {budgetCents !== null && (
        <BudgetBar spentCents={totalCents} budgetCents={budgetCents} />
      )}

      {editing ? (
        <BudgetEditor
          category={category}
          currentCents={budgetCents}
          onDone={() => {
            refocusEdit.current = true
            setEditing(false)
          }}
        />
      ) : (
        <div className="category-status">
          <BudgetStatus spentCents={totalCents} budgetCents={budgetCents} />
          <button
            ref={(el) => {
              if (el && refocusEdit.current) {
                refocusEdit.current = false
                el.focus()
              }
            }}
            type="button"
            className="link-button"
            aria-label={
              budgetCents === null
                ? `Set a ${category} budget`
                : `Edit ${category} budget`
            }
            onClick={() => setEditing(true)}
          >
            {budgetCents === null ? 'Set budget' : 'Edit'}
          </button>
        </div>
      )}
    </li>
  )
}

function BudgetBar({
  spentCents,
  budgetCents,
}: {
  spentCents: number
  budgetCents: number
}) {
  const spent = Math.max(0, spentCents)
  if (spent > budgetCents) {
    // Over budget, the bar's full width is what was spent: a solid part up to
    // the budget, then a hatched overflow, so the overspend has a shape.
    const within = budgetCents === 0 ? 0 : (budgetCents / spent) * 100
    return (
      <div className="bar bar--over" aria-hidden="true">
        <span className="bar-fill" style={{ inlineSize: `${within}%` }} />
        <span className="bar-overflow" />
      </div>
    )
  }
  const used = budgetCents === 0 ? 0 : (spent / budgetCents) * 100
  return (
    <div className="bar" aria-hidden="true">
      <span className="bar-fill" style={{ inlineSize: `${used}%` }} />
    </div>
  )
}

function BudgetStatus({
  spentCents,
  budgetCents,
}: {
  spentCents: number
  budgetCents: number | null
}) {
  if (budgetCents === null) {
    return <span className="category-meta">No budget</span>
  }
  if (spentCents > budgetCents) {
    return (
      <span className="category-meta over-text">
        <AlertIcon />
        <span>
          <strong>Over by {formatCents(spentCents - budgetCents)}</strong> of{' '}
          {formatCents(budgetCents)}
        </span>
      </span>
    )
  }
  return (
    <span className="category-meta">
      {formatCents(budgetCents - spentCents)} left of {formatCents(budgetCents)}
    </span>
  )
}

function UncategorisedRow({
  count,
  totalCents,
  shareBase,
  active,
  onToggle,
}: {
  count: number
  totalCents: number
  shareBase: number
  active: boolean
  onToggle: () => void
}) {
  const changed = useHighlighted(categoryKey('uncategorised'))
  const pct = share(totalCents, shareBase)
  return (
    <li
      className={[
        'category',
        'category--uncategorised',
        active && 'is-active',
        changed && 'is-changed',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="category-line">
        <button
          type="button"
          className="category-name"
          aria-pressed={active}
          onClick={onToggle}
        >
          {UNCATEGORISED_LABEL}
          <span className="sr-only">
            , {count} transaction{count === 1 ? '' : 's'}
          </span>
        </button>
        {pct && <span className="category-share">{pct}</span>}
        <span className="category-total">{formatCents(totalCents)}</span>
      </div>
      <div className="category-status">
        <span className="category-meta">
          {count} to file · not in any budget
        </span>
      </div>
    </li>
  )
}
