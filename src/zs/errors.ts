/** A failed answer, in one line for the person at the page. */
import {
  ProviderError,
  type ZsError,
  findError,
  isZsError,
} from '@txnlab/zerosignal'

import { AccountInUseError, MAX_TICKET_MICRO_USDC } from './client'
import { SlotsHeldError } from './slots'

const AGAIN = 'Try again in a moment.'

/** A node's or provider's own words: theirs, so kept short and on one line. */
function quoted(text: string, max = 160): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * Why an answer failed. `stopped`: the user pressed Stop, which the error
 * alone can't always tell from a stream that broke.
 */
export function errorLine(
  err: unknown,
  { stopped = false }: { stopped?: boolean } = {},
): string {
  if (stopped) return 'Stopped.'
  if (err instanceof AccountInUseError) {
    return 'The assistant is open in another tab of this browser. Close that tab, or use the assistant there.'
  }
  if (err instanceof SlotsHeldError) return slotsHeldLine(err.freeAt)
  if (!isZsError(err)) {
    // An abort signal's reason, from a page or from the runtime.
    if ((err as { name?: unknown } | null)?.name === 'AbortError') {
      return 'Stopped.'
    }
    return `Something went wrong. ${AGAIN}`
  }
  const line = zsLine(err)
  // Money was set aside before the failure. The SDK keeps at it until it is
  // paid out or back in the account; nothing is needed from the user.
  return err.paid
    ? `${line} Anything set aside for it is settled or returned by itself.`
    : line
}

function zsLine(err: ZsError): string {
  switch (err.code) {
    // The signal ended before anything was paid.
    case 'canceled':
      return 'Stopped.'
    case 'mbr_pool_exhausted':
      // The gate found a slot free on chain, and the pool refused anyway,
      // through every retry: a settle still landing (`slots.ts`).
      return 'Earlier answers’ payments are still being settled, and the app’s account has only so many open at a time. Try again in a minute.'
    case 'no_tee_capacity':
      // `admitsNode` refused every node serving the model: free, priced far
      // above the rest, or without the tools the turn sends.
      return 'None of the nodes serving this model can take this answer right now. Try again soon, or pick another model.'
    case 'unsupported_tool':
      return 'The node can’t run the tools this app uses. Pick another model.'
  }
  switch (err.kind) {
    case 'funds':
      return 'The app’s account can’t pay for this answer. Add money, then ask again. If you switched this app off in ZeroSignal, connect again.'
    case 'spend_cap':
      // `ticketSpendGuard` refuses a ticket over the cap and a free one, and
      // the SDK reports both alike once every node has been refused.
      return `No node would take this answer at a price this app accepts: at most $${(MAX_TICKET_MICRO_USDC / 1e6).toFixed(2)} set aside, and never free. Turn off web search, start a new chat, or pick another model.`
    case 'context_exceeded':
      return 'This conversation is too long for the model. Start a new chat.'
    case 'busy':
      return `The nodes serving this model are busy. ${AGAIN}`
    case 'unreachable':
      return 'Couldn’t reach a node. Check your connection and try again.'
    case 'no_route':
      return 'No node serves this model right now. Try again soon, or pick another model.'
    case 'upstream': {
      const said = findError(err, ProviderError)?.message
      return said
        ? `The model’s provider failed: “${quoted(said)}”. ${AGAIN}`
        : `The model’s provider failed. ${AGAIN}`
    }
    case 'interrupted':
      return 'The answer was cut off. Try again.'
    case 'price_rejected':
    case 'operator_fault':
      return 'The node misbehaved, so the answer was stopped. Try again: another node may take it.'
    case 'invalid_request':
      return 'The model refused this request. Try asking another way.'
    default:
      return `Something went wrong. ${AGAIN}`
  }
}

/**
 * Every slot held by an earlier answer that was cut off before its receipt
 * was read: its ticket lapses to the node at its deadline (`slots.ts`).
 */
function slotsHeldLine(freeAt: number | null): string {
  const until =
    freeAt === null
      ? 'until their tickets expire'
      : `until about ${new Date(freeAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  return `Earlier answers were cut off before they could be paid for, so the app’s account can’t take another yet: its slots are held ${until}. They free themselves; nothing is needed from you.`
}
