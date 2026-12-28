/** What the app has left to spend, read from the network. */
import type { Client } from '@txnlab/zerosignal'

/**
 * Base units of USDC (millionths of a dollar) the grant has left, not counting
 * what answers under way have set aside. Null when the user switched the app
 * off: the grant is closed, or stopped until its last request ends.
 *
 * It is all an app has to watch. The node that answers pays the network fees
 * for a request and its payment.
 */
export async function readBalance(
  client: Pick<Client, 'grant'>,
): Promise<bigint | null> {
  const reading = await client.grant()
  return reading?.grant?.active && reading.key?.active
    ? reading.grant.balance
    : null
}

/** How long a grant approved a moment ago is waited for. */
export const GRANT_LANDS_MS = 15_000

/** How often it is looked for. */
export const GRANT_POLL_MS = 2_000

/**
 * Waits until a grant approved a moment ago can be read. The ZeroSignal window
 * answers once the network node it reads has the grant. The one this app reads
 * can be a moment behind, and there the new grant looks like one that was
 * switched off, serving no models. Never rejects: past GRANT_LANDS_MS, what the
 * next read finds is what there is.
 */
export async function waitForGrant(
  client: Pick<Client, 'grant'>,
  signal?: AbortSignal,
): Promise<void> {
  const giveUpAt = Date.now() + GRANT_LANDS_MS
  while (!signal?.aborted) {
    try {
      const reading = await client.grant(signal)
      if (reading?.grant && reading.key) return
    } catch {
      // Unread is not there yet, as far as this can tell.
    }
    if (Date.now() + GRANT_POLL_MS > giveUpAt) return
    await new Promise((r) => setTimeout(r, GRANT_POLL_MS))
  }
}
