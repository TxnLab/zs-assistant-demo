/**
 * The spending grant ZeroSignal Connect handed this app, kept between page
 * loads.
 *
 * The token is a secret: whoever has it can spend what is left in the grant,
 * on AI requests to the operators the user picked and on nothing else. This
 * demo keeps it in localStorage, which any script on the page can read, so an
 * app with third-party scripts should keep it somewhere they cannot reach.
 * Losing it costs nothing: connecting again hands the same token back, and the
 * user can switch the app off in ZeroSignal to get the money out.
 */
import { type NetworkName, parseGrantToken } from '@txnlab/zerosignal'

export interface AppGrant {
  network: NetworkName
  /** All a Client needs to pay from the grant. */
  token: string
}

const KEY = 'zs-assistant-demo:grant'

// Where an earlier version of this app kept the key of an account Connect
// gave it. An app copying this file has no such key: drop this and the line
// in `loadGrant`.
const OLD_KEY = 'zs-assistant-demo:account'

/** The grant saved for `network`, or null. One saved under another network is left alone. */
export function loadGrant(network: NetworkName): AppGrant | null {
  try {
    // Nothing here pays from that account any more, so its key is only a
    // secret left lying about. The user gets its money back in ZeroSignal,
    // which doesn't need this copy.
    localStorage.removeItem(OLD_KEY)
    const raw = localStorage.getItem(KEY)
    if (raw === null) return null
    const v = JSON.parse(raw) as Record<string, unknown>
    if (v.network !== network || typeof v.token !== 'string') return null
    parseGrantToken(v.token) // throws on one that was cut short
    return { network, token: v.token }
  } catch {
    return null
  }
}

/** False when the browser refused the write: the grant then lasts until the tab closes. */
export function saveGrant(grant: AppGrant): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(grant))
    return true
  } catch {
    return false
  }
}

export function forgetGrant(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Nothing was saved.
  }
}

/** The grant's number, which ZeroSignal shows where it doesn't know the app's name. */
export function grantNumber(grant: AppGrant): string {
  return parseGrantToken(grant.token).grantId
}
