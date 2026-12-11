import { useLayoutEffect, useRef } from 'react'

import type { ChatState, PendingApproval } from '../../assistant'
import { useAssistantPanel } from '../AssistantPanel'
import { ApprovalCard, proposalTitle } from './ApprovalCard'
import { usePendingApprovals } from './session-context'
import { TurnView } from './TurnView'

export const STARTERS = [
  'What did I spend the most on last month?',
  'Has any subscription gone up this year?',
  'Any double charges lately?',
  'Sort out my uncategorised transactions',
  'Set my Dining budget to $300',
] as const

// Within this many pixels of the end counts as "at the bottom".
const STICK_PX = 48

export function Conversation({
  chat,
  approvals,
  onAsk,
  starters = true,
  startersDisabled = false,
}: {
  chat: ChatState
  approvals: readonly PendingApproval[]
  onAsk: (question: string) => void
  starters?: boolean
  startersDisabled?: boolean
}) {
  const scroller = useRef<HTMLDivElement>(null)
  // Follows the answer down as it streams, until the user scrolls up to
  // read; scrolling back to the end turns it on again.
  const stick = useRef(true)

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat, approvals])

  const running = chat.turns.find((t) => t.running)

  return (
    <div
      className="conversation"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current =
          el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
      }}
    >
      {chat.turns.length === 0
        ? starters && (
            <div className="starters">
              <p className="starters-title">Ask about this page</p>
              <p className="starters-lead">
                It looks things up in your transactions and budgets, and asks
                before it changes anything.
              </p>
              <ul className="starters-list">
                {STARTERS.map((q) => (
                  <li key={q}>
                    <button
                      type="button"
                      className="starter"
                      disabled={startersDisabled}
                      onClick={() => onAsk(q)}
                    >
                      {q}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )
        : chat.turns.map((turn) => (
            <TurnView
              key={turn.id}
              turn={turn}
              approvals={turn === running ? approvals : undefined}
              // A stopped answer is read to its end, and paid for, in the
              // background; its cost comes in with the result that ends it.
              settling={
                chat.paying &&
                turn.result?.ended === 'stopped' &&
                turn.result.costMicroUsdc === null
              }
            />
          ))}

      {/* Approvals with no running turn to sit in: not expected, but a
          tool waiting on a card nobody can see would hang the answer. */}
      {!running &&
        approvals.map((p) => <ApprovalCard key={p.id} pending={p} />)}
    </div>
  )
}

/**
 * Says out loud that a change waits for approval. It lives outside the
 * assistant panel: a closed sheet is `inert`, and a live region inside it
 * would say nothing.
 */
export function ApprovalAnnouncer() {
  const approvals = usePendingApprovals()
  const { isSheet, isOpen } = useAssistantPanel()
  const newest = approvals.at(-1)
  const where =
    isSheet && !isOpen
      ? 'Open the assistant to approve or decline it.'
      : 'Approve or decline it in the assistant.'
  return (
    <p className="sr-only" aria-live="assertive">
      {newest
        ? `Approval needed: ${proposalTitle(newest.proposal)}. ${where}`
        : ''}
    </p>
  )
}
