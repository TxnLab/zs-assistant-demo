import { useMemo } from 'react'
import {
  findDuplicateCharges,
  formatCents,
  formatDay,
  formatMonth,
  monthOverview,
} from '../data'
import type { SpendingData } from '../data'
import { AlertIcon, ArrowDown, ArrowUp, CheckIcon } from './icons'
import { compareWithPrevious, monthRange, uncategorisedIn } from './month-stats'
import type { MonthComparison } from './month-stats'

const monthName = (month: string) => formatMonth(month).split(' ')[0]

export function MonthSummary({
  data,
  month,
  now,
  uncategorisedActive,
  onShowUncategorised,
  onShowMerchant,
}: {
  data: SpendingData
  month: string
  now: Date
  uncategorisedActive: boolean
  onShowUncategorised: () => void
  onShowMerchant: (merchant: string) => void
}) {
  const overview = useMemo(() => monthOverview(data, month), [data, month])
  const comparison = compareWithPrevious(data, month, overview.totalCents, now)
  const uncategorised = useMemo(
    () => uncategorisedIn(data, month),
    [data, month],
  )
  const duplicates = useMemo(
    () => findDuplicateCharges(data, monthRange(month)),
    [data, month],
  )
  const underWay = comparison?.throughDay != null

  return (
    <section className="summary" aria-labelledby="summary-title">
      <div className="summary-total">
        <h2 className="eyebrow" id="summary-title">
          Spent in {monthName(month)}
          {underWay && ' so far'}
        </h2>
        <p className="total-figure">{formatCents(overview.totalCents)}</p>
        <p className="total-meta">
          {overview.count} transaction{overview.count === 1 ? '' : 's'}
          {comparison && <Comparison c={comparison} />}
        </p>
      </div>

      <div className="summary-notes">
        {uncategorised.count > 0 ? (
          <button
            type="button"
            className="note note--action"
            aria-pressed={uncategorisedActive}
            onClick={onShowUncategorised}
          >
            {/* The spaces between spans keep the button's accessible name
                from running together ("7Uncategorised…"). */}
            <span className="note-figure">{uncategorised.count}</span>{' '}
            <span className="note-body">
              <span className="note-title">
                Uncategorised transaction
                {uncategorised.count === 1 ? '' : 's'}
              </span>{' '}
              <span className="note-detail">
                {formatCents(uncategorised.totalCents)} not filed ·{' '}
                <span className="note-cta">
                  {uncategorisedActive ? 'Showing them' : 'Review'}
                </span>
              </span>
            </span>
          </button>
        ) : (
          <p className="note note--quiet">
            <CheckIcon />
            <span className="note-body">
              <span className="note-title">Everything is filed</span>
            </span>
          </p>
        )}

        {duplicates.length > 0 && (
          <div className="note note--warn" role="note">
            <AlertIcon />
            <span className="note-body">
              <span className="note-title">
                Possible double charge{duplicates.length === 1 ? '' : 's'}
              </span>
              {duplicates.map((group) => (
                <span className="note-detail" key={group[0].id}>
                  <span className="merchant">{group[0].merchant}</span>,{' '}
                  {formatCents(group[0].amountCents)} ×{group.length} on{' '}
                  {formatDay(group[0].date)} ·{' '}
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onShowMerchant(group[0].merchant)}
                  >
                    Show
                  </button>
                </span>
              ))}
            </span>
          </div>
        )}
      </div>
    </section>
  )
}

function Comparison({ c }: { c: MonthComparison }) {
  const against = c.throughDay
    ? `${formatDay(`${c.month}-01`)}–${c.throughDay}`
    : monthName(c.month)
  if (c.deltaCents === 0) {
    return <span className="delta"> · Same as {against}</span>
  }
  const more = c.deltaCents > 0
  const pct =
    c.totalCents > 0
      ? Math.round((Math.abs(c.deltaCents) / c.totalCents) * 100)
      : null
  return (
    <span className={`delta ${more ? 'delta--up' : 'delta--down'}`}>
      {' · '}
      {more ? <ArrowUp /> : <ArrowDown />}
      {formatCents(Math.abs(c.deltaCents))} {more ? 'more' : 'less'} than{' '}
      {against}
      {pct !== null && ` (${pct}%)`}
    </span>
  )
}
