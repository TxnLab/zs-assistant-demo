import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import type { Category } from '../data'
import { centsToInput, parseDollars } from './money'
import { useStore } from './store-context'

/** Inline form: dollars in, whole cents to the store. */
export function BudgetEditor({
  category,
  currentCents,
  onDone,
}: {
  category: Category
  currentCents: number | null
  onDone: () => void
}) {
  const store = useStore()
  const id = useId()
  const [text, setText] = useState(
    currentCents === null ? '' : centsToInput(currentCents),
  )
  const [error, setError] = useState<string | null>(null)

  function save(e: FormEvent) {
    e.preventDefault()
    const parsed = parseDollars(text)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    store.setBudget(category, parsed.cents)
    onDone()
  }

  return (
    <form
      className="budget-editor"
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onDone()
        }
      }}
      noValidate
    >
      <label className="budget-label" htmlFor={`${id}-amount`}>
        Monthly budget for {category}
      </label>
      <div className="budget-row">
        <span className="money-input">
          <span aria-hidden="true">$</span>
          <input
            id={`${id}-amount`}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            value={text}
            aria-invalid={error !== null}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => {
              setText(e.target.value)
              setError(null)
            }}
          />
        </span>
        <button type="submit" className="button button--primary">
          Save
        </button>
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
      {currentCents !== null && (
        <button
          type="button"
          className="link-button link-button--danger"
          onClick={() => {
            store.setBudget(category, null)
            onDone()
          }}
        >
          Remove budget
        </button>
      )}
    </form>
  )
}
