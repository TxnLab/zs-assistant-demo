/** A failed answer, in one line for the person at the page. */
import {
  ProviderError,
  type ZsError,
  findError,
  isZsError,
} from '@txnlab/zerosignal'

import { GrantInUseError, MAX_TICKET_MICRO_USDC } from './client'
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
  if (err instanceof GrantInUseError) {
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
  // Money was set aside before the failure. The node settles it or lets it
  // lapse, unless the node has gone for good: then only the user can end the
  // ticket, which the slots notice says (`slots.ts`).
  return err.paid
    ? `${line} Money set aside for it is usually settled or returned within minutes.`
    : line
}

function zsLine(err: ZsError): string {
  switch (err.code) {
    // The signal ended before anything was paid.
    case 'canceled':
      return 'Stopped.'
    case 'grant_key_too_many_tickets':
    case 'grant_deposit_too_low':
      // The gate found a slot free on chain, and the grant refused anyway,
      // through every retry: a settle still landing (`slots.ts`).
      return 'Earlier answers’ payments are still being settled, and this app can have only so many open at a time. Try again in a minute.'
    case 'grant_not_found':
    case 'grant_revoked':
    case 'grant_key_not_found':
    case 'grant_key_revoked':
      return 'This app has been switched off in ZeroSignal. Connect again to use the assistant.'
    // Every code from here to `no_tee_capacity` has kind `funds`, though more
    // money changes nothing.
    case 'grant_free_ticket':
      // The nodes that charge for the model didn't take the answer, and the
      // one left serves it free, which a grant can't pay for.
      return 'None of the operators you picked for this app can take this answer right now. Try again soon, or pick another model.'
    case 'grant_ticket_too_long':
      return 'The node serving this model holds money for longer than this app may set it aside. Pick another model.'
    case 'grant_expired':
    case 'grant_key_expired':
    case 'grant_daily_limit':
    case 'grant_key_daily_limit':
    case 'grant_key_total_limit':
    case 'grant_key_ticket_limit':
      // Connect sets none of these, but the grant's owner can, elsewhere.
      return 'A limit set on this app’s spending grant stops this answer. Adding money won’t change that.'
    case 'grant_operator_not_approved':
      return 'None of the operators you picked for this app serves this model now. Pick another model, or change the operators in ZeroSignal → Settings → App accounts.'
    case 'no_tee_capacity':
      // `admitsNode` refused every node serving the model: priced far above
      // the rest, or without the tools the turn sends.
      return 'None of the nodes serving this model can take this answer right now. Try again soon, or pick another model.'
    case 'unsupported_tool':
      return 'The node can’t run the tools this app uses. Pick another model.'
  }
  switch (err.kind) {
    case 'funds':
      return 'There isn’t enough left to set aside for this answer. Add money, then ask again.'
    case 'spend_cap':
      return `No node would take this answer at a price this app accepts: at most $${(MAX_TICKET_MICRO_USDC / 1e6).toFixed(2)} set aside. Turn off web search, start a new chat, or pick another model.`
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
 * was read: its ticket lapses to the node at its deadline (`slots.ts`). With
 * no time to give, that deadline may have passed with the node gone, and then
 * only the user can end the ticket.
 */
function slotsHeldLine(freeAt: number | null): string {
  const why =
    'Earlier answers were cut off before they could be paid for, so this app can’t ask for another yet:'
  if (freeAt === null) {
    return `${why} its slots are held. They usually free themselves in minutes. If they don’t, free them in ZeroSignal → Settings → App accounts.`
  }
  const time = new Date(freeAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
  return `${why} its slots are held until about ${time}. They free themselves; nothing is needed from you.`
}
