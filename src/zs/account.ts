/**
 * The app account ZeroSignal Connect handed this app, kept between page
 * loads.
 *
 * The seed is the account's whole key, and it controls real money: whatever
 * the user put in the account. This demo keeps it in localStorage, which any
 * script on the page can read, so an app with third-party scripts should keep
 * it somewhere they cannot reach. Losing it costs nothing: connecting again
 * hands the same account back, and the user can switch the app off in
 * ZeroSignal to get the money out.
 */
import type { NetworkName } from '@txnlab/zerosignal'

export interface AppAccount {
  network: NetworkName
  address: string
  /** Goes up by one each time the user switches the app off and connects again. */
  generation: number
  /** 32 bytes. */
  seed: Uint8Array
}

const KEY = 'zs-assistant-demo:account'

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

/** The account saved for `network`, or null. One saved under another network is left alone. */
export function loadAccount(network: NetworkName): AppAccount | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw === null) return null
    const v = JSON.parse(raw) as Record<string, unknown>
    if (
      v.network !== network ||
      typeof v.address !== 'string' ||
      typeof v.generation !== 'number' ||
      typeof v.seed !== 'string'
    ) {
      return null
    }
    const seed = fromBase64(v.seed)
    if (seed.length !== 32) return null
    return { network, address: v.address, generation: v.generation, seed }
  } catch {
    return null
  }
}

/** False when the browser refused the write: the account then lasts until the tab closes. */
export function saveAccount(account: AppAccount): boolean {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({ ...account, seed: toBase64(account.seed) }),
    )
    return true
  } catch {
    return false
  }
}

export function forgetAccount(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Nothing was saved.
  }
}
