import { useId, useMemo } from 'react'
import {
  CATEGORIES,
  UNCATEGORISED_LABEL,
  formatCents,
  formatDay,
  formatMonth,
  searchTransactions,
} from '../data'
import type { Category, SpendingData, Transaction } from '../data'
import { isFiltering, NO_FILTER } from './filter'
import type { TableFilter } from './filter'
import { useHighlighted } from './highlight'
import { SearchIcon } from './icons'
import { monthRange } from './month-stats'
import { useStore } from './store-context'

export function TransactionTable({
  data,
  month,
  filter,
  onFilterChange,
}: {
  data: SpendingData
  month: string
  filter: TableFilter
  onFilterChange: (filter: TableFilter) => void
}) {
  const ids = useId()
  const all = useMemo(
    () => searchTransactions(data, monthRange(month)),
    [data, month],
  )
  const shown = useMemo(
    () =>
      searchTransactions(data, {
        ...monthRange(month),
        text: filter.text.trim() || undefined,
        category: filter.category ?? undefined,
      }),
    [data, month, filter],
  )
  const filtering = isFiltering(filter)
  const clear = () => onFilterChange(NO_FILTER)

  return (
    <section
      className="transactions"
      id="transactions"
      aria-labelledby={`${ids}-title`}
    >
      <div className="section-head">
        <h2 className="section-title" id={`${ids}-title`}>
          Transactions
        </h2>
        <p className="section-hint count" aria-live="polite">
          {filtering
            ? `${shown.matched} of ${all.matched}`
            : `${all.matched} transaction${all.matched === 1 ? '' : 's'}`}
          {' · '}
          <span className="num">{formatCents(shown.totalCents)}</span>
        </p>
      </div>

      <div className="filters" role="search" aria-label="Filter transactions">
        <label className="search">
          <SearchIcon />
          <span className="sr-only">Search merchant or memo</span>
          <input
            type="search"
            placeholder="Search merchant or memo"
            value={filter.text}
            onChange={(e) =>
              onFilterChange({ ...filter, text: e.target.value })
            }
          />
        </label>
        <label className="sr-only" htmlFor={`${ids}-category`}>
          Category
        </label>
        <span className="select">
          <select
            id={`${ids}-category`}
            value={filter.category ?? ''}
            onChange={(e) =>
              onFilterChange({
                ...filter,
                category:
                  e.target.value === ''
                    ? null
                    : (e.target.value as Category | 'uncategorised'),
              })
            }
          >
            <option value="">All categories</option>
            <option value="uncategorised">{UNCATEGORISED_LABEL}</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </span>
        {filtering && (
          <button type="button" className="button" onClick={clear}>
            Clear filters
          </button>
        )}
      </div>

      {/* The explicit roles keep this a table for screen readers when the
          narrow layout restyles rows as grids: browsers drop table semantics
          from elements whose `display` is changed. */}
      {shown.matched > 0 && (
        <table className="txn-table" role="table">
          <caption className="sr-only">
            Transactions in {formatMonth(month)}, newest first
          </caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col" className="c-date">
                Date
              </th>
              <th role="columnheader" scope="col" className="c-merchant">
                Merchant
              </th>
              <th role="columnheader" scope="col" className="c-memo">
                Memo
              </th>
              <th role="columnheader" scope="col" className="c-category">
                Category
              </th>
              <th role="columnheader" scope="col" className="c-amount">
                Amount
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {shown.rows.map((t) => (
              <TransactionRow key={t.id} t={t} />
            ))}
          </tbody>
        </table>
      )}

      {shown.matched === 0 && (
        <div className="empty">
          <p>
            {all.matched === 0
              ? `No transactions in ${formatMonth(month)}.`
              : `Nothing in ${formatMonth(month)} matches these filters.`}
          </p>
          {filtering && (
            <button type="button" className="button" onClick={clear}>
              Clear filters
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function TransactionRow({ t }: { t: Transaction }) {
  const store = useStore()
  const changed = useHighlighted(t.id)
  const refund = t.amountCents < 0
  const selectId = useId()

  return (
    <tr
      role="row"
      data-id={t.id}
      className={['txn', changed && 'is-changed'].filter(Boolean).join(' ')}
    >
      <td role="cell" className="c-date">
        <time dateTime={t.date}>{formatDay(t.date)}</time>
      </td>
      <td role="cell" className="c-merchant">
        <span className="merchant">{t.merchant}</span>
      </td>
      <td role="cell" className="c-memo">
        {t.memo && (
          <span className="memo" title={t.memo}>
            {t.memo}
          </span>
        )}
      </td>
      <td role="cell" className="c-category">
        <label className="sr-only" htmlFor={selectId}>
          Category for {t.merchant} on {formatDay(t.date)}
        </label>
        <span
          className={`select select--cell${t.category === null ? ' is-empty' : ''}`}
        >
          <select
            id={selectId}
            value={t.category ?? ''}
            onChange={(e) =>
              store.setCategory(
                [t.id],
                e.target.value === '' ? null : (e.target.value as Category),
              )
            }
          >
            <option value="">{UNCATEGORISED_LABEL}</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </span>
      </td>
      <td role="cell" className={`c-amount${refund ? ' is-refund' : ''}`}>
        {refund && <span className="refund-tag">Refund</span>}
        <span className="num">{formatCents(t.amountCents)}</span>
      </td>
    </tr>
  )
}
