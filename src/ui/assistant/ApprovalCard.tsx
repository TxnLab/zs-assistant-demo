import { useId } from 'react'

import type { PendingApproval, Proposal } from '../../assistant'
import { UNCATEGORISED_LABEL, formatCents, formatDay } from '../../data'
import { plural } from './format'
import { useSession } from './session-context'

/** The card's headline, also what a screen reader is told when it appears. */
export function proposalTitle(p: Proposal): string {
  if (p.kind === 'set_category') {
    const n = plural(p.rows.length, 'transaction')
    return p.category ? `File ${n} under ${p.category}` : `Un-file ${n}`
  }
  return p.to === null
    ? `Remove the ${p.category} budget`
    : `Set the ${p.category} budget to ${formatCents(p.to)} a month`
}

/**
 * A change the assistant wants to make, waiting for the user. Built to read
 * as a form the app is showing, not as something the model wrote: the rows
 * come from the store, and nothing changes until Approve.
 */
export function ApprovalCard({ pending }: { pending: PendingApproval }) {
  const { approvals } = useSession()
  const ids = useId()
  const p = pending.proposal

  return (
    <section
      className="approval"
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-desc`}
    >
      <p className="approval-eyebrow">The assistant asks to change your data</p>
      <h3 className="approval-title" id={`${ids}-title`}>
        {proposalTitle(p)}
      </h3>

      {p.kind === 'set_category' ? (
        <ul
          className="approval-rows"
          id={`${ids}-desc`}
          aria-label="Transactions this files"
          // Scrolls past about six rows, so it must be reachable by keyboard.
          tabIndex={0}
        >
          {p.rows.map((r) => (
            <li key={r.id} className="approval-row">
              <span className="merchant">{r.merchant}</span>
              <span className="num approval-amount">
                {formatCents(r.amountCents)}
              </span>
              <span className="approval-sub">
                {formatDay(r.date)} · now{' '}
                <span className={r.from ? undefined : 'is-unfiled'}>
                  {r.from ?? UNCATEGORISED_LABEL}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="approval-budget" id={`${ids}-desc`}>
          {p.from === null
            ? `${p.category} has no budget now.`
            : `Now ${formatCents(p.from)} a month.`}
        </p>
      )}

      <div className="approval-actions">
        <button
          type="button"
          className="button button--primary"
          onClick={() => approvals.resolve(pending.id, true)}
        >
          Approve
        </button>
        <button
          type="button"
          className="button"
          onClick={() => approvals.resolve(pending.id, false)}
        >
          Decline
        </button>
        <span className="approval-hint">
          Nothing changes until you approve.
        </span>
      </div>
    </section>
  )
}
