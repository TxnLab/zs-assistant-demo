/**
 * Asking the user before the assistant changes anything. A tool that would
 * change the app's data describes the change here and waits. The UI renders
 * each pending proposal as a card with Approve and Decline, and the tool goes
 * on only when the user says yes. The queue itself knows nothing of React:
 * `get` and `subscribe` are what `useSyncExternalStore` wants.
 */
import type { Category } from '../data'

export type Proposal =
  | {
      kind: 'set_category'
      /** null un-files the rows. */
      category: Category | null
      rows: {
        id: string
        date: string
        merchant: string
        amountCents: number
        from: Category | null
      }[]
    }
  | {
      kind: 'set_budget'
      category: Category
      /** Cents per month; null means no budget. */
      from: number | null
      to: number | null
    }

export interface PendingApproval {
  id: string
  proposal: Proposal
}

export interface Approvals {
  /** The same array until it changes. */
  get(): readonly PendingApproval[]
  subscribe(listener: () => void): () => void
  /**
   * Resolves true (approved) or false (declined). Rejects with the signal's
   * reason if it aborts first, and the card goes away.
   */
  request(proposal: Proposal, signal?: AbortSignal): Promise<boolean>
  /** The UI calls this. An id that is not pending is ignored. */
  resolve(id: string, approved: boolean): void
}

export function createApprovals(): Approvals {
  let pending: readonly PendingApproval[] = []
  const answers = new Map<string, (approved: boolean) => void>()
  const listeners = new Set<() => void>()
  let counter = 0

  function setPending(next: readonly PendingApproval[]): void {
    pending = next
    for (const listener of [...listeners]) listener()
  }

  return {
    get: () => pending,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    request(proposal, signal) {
      return new Promise<boolean>((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason)
        const id = `approval-${++counter}`
        const onAbort = () => {
          answers.delete(id)
          setPending(pending.filter((p) => p.id !== id))
          reject(signal?.reason)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        answers.set(id, (approved) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(approved)
        })
        setPending([...pending, { id, proposal }])
      })
    },
    resolve(id, approved) {
      const answer = answers.get(id)
      if (!answer) return
      answers.delete(id)
      setPending(pending.filter((p) => p.id !== id))
      answer(approved)
    },
  }
}
