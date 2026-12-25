/**
 * ZeroSignal Connect, and the Client that pays from the grant it hands over.
 */
import {
  Client,
  type NetworkName,
  type SpendGuard,
  type StorageAdapter,
  networkNames,
  parseGrantToken,
} from '@txnlab/zerosignal'
import { type ConnectResult, connect } from '@txnlab/zerosignal/connect'

import type { AppGrant } from './grant'
import { localStorageJournal } from './journal'

/** The network this build expects: `VITE_ZS_NETWORK`, mainnet when unset. */
export const NETWORK: NetworkName = (() => {
  const name = import.meta.env.VITE_ZS_NETWORK || 'mainnet'
  if (!(networkNames as readonly string[]).includes(name)) {
    throw new Error(`VITE_ZS_NETWORK is not a network: ${name}`)
  }
  return name as NetworkName
})()

// Fixed when the app is built, never read from the page's URL: the popup's
// origin is the only one a reply is trusted from, so a link must not be able
// to choose it. Unset, the SDK opens zerosignal.ai.
const CONNECT_URL = import.meta.env.VITE_ZS_CONNECT_URL || undefined

export type { ConnectResult }

/** What `openConnect` takes. */
export interface ConnectOptions {
  /** The name the window shows the user. */
  appName: string
  /** The balance to suggest, in USDC base units. The user decides. */
  cap?: bigint
  /**
   * The ids of the models the app needs, if it works with only a few: the
   * window then has the user pick an operator that serves one. This app takes
   * any model that can use tools (`models.ts`), so it names none.
   */
  models?: string[]
  signal?: AbortSignal
}

/**
 * Opens the ZeroSignal Connect window, where the user sets money aside for
 * this app and picks the operators it may pay. Call it straight from a click
 * handler, before anything is awaited there: the window opens inside this
 * call, and a browser blocks a window opened after the click's task has ended.
 */
export function openConnect(opts: ConnectOptions): Promise<ConnectResult> {
  return connect({
    ...opts,
    // The window refuses, before any money moves, if it is on another.
    network: NETWORK,
    ...(CONNECT_URL && { url: CONNECT_URL }),
  })
}

/** The grant in an approved result, as `saveGrant` keeps it. */
export function toAppGrant(
  result: Extract<ConnectResult, { kind: 'approved' }>,
): AppGrant {
  return { network: result.network, token: result.grantToken }
}

/**
 * The most one ticket may set aside, in microUSDC (the node's price, before
 * the protocol fee). A node sets aside the most an answer could cost (all of
 * its output limit, and with web search on, room for every search's results)
 * and charges what was used, usually a cent or less. This is a backstop for
 * something wild, such as a runaway conversation or a node priced far above
 * its peers, not a budget: what the grant holds is the budget. It is low
 * enough that a few tickets at the cap fit in a modest one.
 */
export const MAX_TICKET_MICRO_USDC = 250_000

/**
 * The app's spending policy. A ticket over the cap moves the turn on to the
 * next node; when even the cheapest expected is over it, the turn fails with
 * kind `spend_cap`.
 */
export const ticketSpendGuard: SpendGuard = {
  admit(estimate) {
    if (estimate > MAX_TICKET_MICRO_USDC) {
      throw new Error(`An answer would set aside over ${MAX_TICKET_MICRO_USDC}`)
    }
  },
  reserve(_ticketId, maxPrice) {
    if (maxPrice > MAX_TICKET_MICRO_USDC) {
      throw new Error(`A ticket priced at ${maxPrice}, over the cap`)
    }
  },
  settle() {},
  release() {},
}

// The model catalog, saved so a reload lists models before the chain read
// and the first probes return. Storage can be unavailable (a private window,
// blocked site data); the SDK then starts cold.
const catalogStorage: StorageAdapter = {
  async get(key) {
    try {
      return localStorage.getItem(key) ?? undefined
    } catch {
      return undefined
    }
  },
  async set(key, value) {
    try {
      localStorage.setItem(key, value)
    } catch {
      // Starts cold next time.
    }
  },
  async delete(key) {
    try {
      localStorage.removeItem(key)
    } catch {
      // Nothing was saved.
    }
  },
}

/** Another tab of this browser already runs a Client for the grant. */
export class GrantInUseError extends Error {
  name = 'GrantInUseError'
  constructor() {
    super('The grant is in use in another tab')
  }
}

// What stopClient releases, per Client.
const unlocks = new WeakMap<Client, () => Promise<void>>()

/**
 * Holds the grant's key for this tab until the returned function is called, or
 * rejects with GrantInUseError when another tab holds it. `address` is the
 * key's, which is public: a lock's name can be read by every script here.
 *
 * What the function returns settles once the browser has let the lock go, a
 * moment later. A start that didn't wait for it would find the grant in use by
 * this very tab, as React's StrictMode does on every load in development.
 *
 * Two Clients paying with one key each sweep its open tickets, each reads the
 * other's live ones as nobody's, and both would settle the same ticket. The
 * SDK refuses a second Client over one journal object in a page, but other
 * tabs have their own. A Web Lock spans the tabs.
 */
function holdGrant(address: string): Promise<() => Promise<void>> {
  const locks = globalThis.navigator?.locks
  // Every current browser has Web Locks. Without them, a second tab is not
  // caught: the app goes on, as it did before tabs were checked.
  if (!locks) return Promise.resolve(async () => {})
  return new Promise((resolve, reject) => {
    let unlock!: () => void
    const held = new Promise<void>((r) => (unlock = r))
    const released = locks.request(
      `zs-assistant-demo:grant:${address}`,
      { ifAvailable: true },
      (lock) => {
        if (!lock) return reject(new GrantInUseError())
        resolve(() => {
          unlock()
          return released
        })
        // The lock is held until this settles.
        return held
      },
    )
    released.catch(reject)
  })
}

/**
 * A Client that pays from `grant`. It reads the escrow's settings from the
 * network, so it fails when the network can't be reached. Rejects with
 * GrantInUseError when another tab runs one for the grant. Stop it with
 * `stopClient`, which frees the grant for another tab.
 */
export async function startClient(
  grant: AppGrant,
  signal?: AbortSignal,
): Promise<Client> {
  const unlock = await holdGrant(parseGrantToken(grant.token).address)
  try {
    const client = await Client.create(
      {
        // Holds the network, the grant and the key that signs for it, which
        // never leaves this page.
        grantToken: grant.token,
        spendGuard: ticketSpendGuard,
        storage: catalogStorage,
        stores: { journal: localStorageJournal() },
      },
      signal,
    )
    unlocks.set(client, unlock)
    return client
  } catch (err) {
    await unlock()
    throw err
  }
}

/** How long `stopClient` waits for payments still being sent. */
const STOP_WAIT_MS = 15_000

/**
 * Stops `client` once the payments it is sending are sent, and frees the
 * grant for another tab.
 *
 * It waits only for payments already under way. An answer still running, or
 * one stopped and still being read in the background, has not started its
 * payment yet: await `chat.idle()` first. A ticket closed before its receipt
 * was read is left to the journal, and that is not cheap: the node's charge
 * then stands alone on the ticket, which keeps its slot until it lapses at
 * the ticket's deadline.
 */
export async function stopClient(client: Client): Promise<void> {
  try {
    await client.waitSettles(AbortSignal.timeout(STOP_WAIT_MS)).catch(() => {})
    await client.close()
  } finally {
    await unlocks.get(client)?.()
    unlocks.delete(client)
  }
}
