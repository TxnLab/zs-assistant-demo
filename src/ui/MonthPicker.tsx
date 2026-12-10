import { useId } from 'react'
import { formatMonth } from '../data'
import { ChevronLeft, ChevronRight } from './icons'

/** Previous / next, plus a select to jump to any month that has data. */
export function MonthPicker({
  months,
  month,
  onChange,
}: {
  /** Newest first, as `monthsWithData` returns them. */
  months: readonly string[]
  month: string
  onChange: (month: string) => void
}) {
  const selectId = useId()
  const i = months.indexOf(month)
  const older = i >= 0 ? months[i + 1] : undefined
  const newer = i > 0 ? months[i - 1] : undefined

  return (
    <div className="month-picker" role="group" aria-label="Month">
      <button
        type="button"
        className="icon-button"
        aria-label="Previous month"
        disabled={!older}
        onClick={() => older && onChange(older)}
      >
        <ChevronLeft />
      </button>
      <label className="sr-only" htmlFor={selectId}>
        Month
      </label>
      <span className="select select--month">
        <select
          id={selectId}
          value={month}
          onChange={(e) => onChange(e.target.value)}
        >
          {months.map((m) => (
            <option key={m} value={m}>
              {formatMonth(m)}
            </option>
          ))}
        </select>
      </span>
      <button
        type="button"
        className="icon-button"
        aria-label="Next month"
        disabled={!newer}
        onClick={() => newer && onChange(newer)}
      >
        <ChevronRight />
      </button>
    </div>
  )
}
