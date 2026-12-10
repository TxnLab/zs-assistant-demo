import { memo, useId, useState } from 'react'

import type { ChatTurn, PendingApproval } from '../../assistant'
import type { Activity } from '../../zs'
import { AlertIcon, CheckIcon, CloseIcon } from '../icons'
import { AnswerText, SourceList } from './Answer'
import { ApprovalCard } from './ApprovalCard'
import { formatCost, formatTokens, plural, statusWords } from './format'

/**
 * One question and its answer. Finished turns never change, and the chat
 * hands back the same turn object for them, so `memo` skips them while the
 * running turn streams many updates a second.
 */
export const TurnView = memo(function TurnView({
  turn,
  approvals,
}: {
  turn: ChatTurn
  /** Only for the running turn: the changes it is waiting on. */
  approvals?: readonly PendingApproval[]
}) {
  const { progress, result } = turn
  const status = progress ? statusWords(progress.status) : null
  const text = result?.text ?? progress?.text ?? ''

  return (
    <article className="turn" aria-label={`You asked: ${turn.question}`}>
      <p className="question">{turn.question}</p>

      {progress && progress.activity.length > 0 && (
        <LookupList activity={progress.activity} />
      )}

      {text && <AnswerText text={text} sources={result?.sources} />}

      {turn.running && (
        <>
          {approvals?.map((p) => (
            <ApprovalCard key={p.id} pending={p} />
          ))}
          {status && (
            <p className="turn-status" role="status">
              <span className="pulse" aria-hidden="true" />
              {status}
            </p>
          )}
        </>
      )}

      {result && (
        <>
          <SourceList sources={result.sources} />
          {result.problem && (
            <p className="turn-problem">
              <AlertIcon />
              <span>{result.problem}</span>
            </p>
          )}
          <TurnMeta result={result} />
        </>
      )}
    </article>
  )
})

function TurnMeta({ result }: { result: NonNullable<ChatTurn['result']> }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const n = result.activity.length
  return (
    <div className="turn-meta">
      <p className="turn-meta-line">
        {n > 0 && (
          <>
            <button
              type="button"
              className="meta-toggle"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen(!open)}
            >
              {plural(n, 'lookup')}
            </button>
            <span aria-hidden="true"> · </span>
          </>
        )}
        <span>{formatCost(result.costMicroUsdc)}</span>
        {result.tokens && (
          <>
            <span aria-hidden="true"> · </span>
            <span>{formatTokens(result.tokens)}</span>
          </>
        )}
      </p>
      {n > 0 && open && (
        <div id={listId}>
          <LookupList activity={result.activity} />
        </div>
      )}
    </div>
  )
}

const STATE_WORDS: Record<Activity['state'], string> = {
  running: 'running',
  done: 'done',
  failed: 'failed',
}

export function LookupList({ activity }: { activity: readonly Activity[] }) {
  return (
    <ul className="lookups" aria-label="Lookups">
      {activity.map((a) => (
        <li key={a.id} className={`lookup is-${a.state}`}>
          <span className="lookup-icon" aria-hidden="true">
            {a.state === 'running' ? (
              <span className="spinner" />
            ) : a.state === 'done' ? (
              <CheckIcon />
            ) : (
              <CloseIcon />
            )}
          </span>
          <span className="lookup-label">
            {a.kind === 'web' ? 'Web: ' : ''}
            {a.url ? (
              <a href={a.url} target="_blank" rel="noopener noreferrer">
                {a.label}
              </a>
            ) : (
              a.label
            )}
          </span>{' '}
          {/* The state in words: the icon alone would be colour and shape. */}
          <span className={a.state === 'failed' ? 'lookup-state' : 'sr-only'}>
            {STATE_WORDS[a.state]}
          </span>
        </li>
      ))}
    </ul>
  )
}
