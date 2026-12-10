/**
 * ZeroSignal Connect, and the Client that pays from the account it hands
 * over.
 */
import {
  Client,
  type NetworkName,
  type SpendGuard,
  type StorageAdapter,
  networkNames,
} from '@txnlab/zerosignal'
import {
  CONNECT_CLIENT_CONFIG,
  type ConnectResult,
  connect,
  connectSigner,
} from '@txnlab/zerosignal/connect'

import type { AppAccount } from './account'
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
  signal?: AbortSignal
}

/**
 * Opens the ZeroSignal Connect window, where the user funds an account for
 * this app. Call it straight from a click handler, before anything is awaited
 * there: the window opens inside this call, and a browser blocks a window
 * opened after the click's task has ended.
 */
export function openConnect(opts: ConnectOptions): Promise<ConnectResult> {
  return connect({
    ...opts,
    // The window refuses, before any money moves, if it is on another.
    network: NETWORK,
    ...(CONNECT_URL && { url: CONNECT_URL }),
  })
}

/** The account in an approved result, as `saveAccount` keeps it. */
export function toAppAccount(
  result: Extract<ConnectResult, { kind: 'approved' }>,
): AppAccount {
  const { network, address, generation, seed } = result
  return { network, address, generation, seed }
}

/**
 * The most one ticket may set aside, in microUSDC (the node's price, before
 * the protocol fee). A node sets aside the most an answer could cost (all of
 * its output limit, and with web search on, room for every search's results)
 * and charges what was used, usually a cent or less. This is a backstop for
 * something wild, such as a runaway conversation or a node priced far above
 * its peers, not a budget: what the account holds is the budget. It is low
 * enough that two tickets at the cap fit in a modestly funded account.
 */
export const MAX_TICKET_MICRO_USDC = 250_000

/**
 * The app's spending policy. A ticket over the cap moves the turn on to the
 * next node; when even the cheapest expected is over it, the turn fails with
 * kind `spend_cap`.
 *
 * A free ticket (`maxPrice` 0) is refused too: see `admitsNode` in
 * `models.ts`, which keeps turns off nodes that advertise the model free.
 * This catches a node whose price changed after it was read.
 */
export const ticketSpendGuard: SpendGuard = {
  admit(estimate) {
    if (estimate > MAX_TICKET_MICRO_USDC) {
      throw new Error(`An answer would set aside over ${MAX_TICKET_MICRO_USDC}`)
    }
  },
  reserve(_ticketId, maxPrice) {
    if (maxPrice === 0) throw new Error('A free ticket: not for this app')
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

/** Another tab of this browser already runs a Client for the account. */
export class AccountInUseError extends Error {
  name = 'AccountInUseError'
  constructor() {
    super('The account is in use in another tab')
  }
}

// What stopClient releases, per Client.
const unlocks = new WeakMap<Client, () => void>()

/**
 * Holds the account for this tab until the returned function is called, or
 * rejects with AccountInUseError when another tab holds it.
 *
 * Two Clients paying from one account each sweep its open tickets, each
 * reads the other's live ones as nobody's, and both would refund or settle
 * the same ticket. The SDK refuses a second Client over one journal object
 * in a page, but other tabs have their own. A Web Lock spans the tabs.
 */
function holdAccount(address: string): Promise<() => void> {
  const locks = globalThis.navigator?.locks
  // Every current browser has Web Locks. Without them, a second tab is not
  // caught: the app goes on, as it did before tabs were checked.
  if (!locks) return Promise.resolve(() => {})
  return new Promise((resolve, reject) => {
    let unlock!: () => void
    const held = new Promise<void>((r) => (unlock = r))
    locks
      .request(
        `zs-assistant-demo:account:${address}`,
        { ifAvailable: true },
        (lock) => {
          if (!lock) return reject(new AccountInUseError())
          resolve(unlock)
          // The lock is held until this settles.
          return held
        },
      )
      .catch(reject)
  })
}

/**
 * A Client that pays from `account`. It reads the escrow's settings from
 * the network, so it fails when the network can't be reached. Rejects with
 * AccountInUseError when another tab runs one for the account. Stop it with
 * `stopClient`, which frees the account for another tab.
 */
export async function startClient(
  account: AppAccount,
  signal?: AbortSignal,
): Promise<Client> {
  const unlock = await holdAccount(account.address)
  try {
    const client = await Client.create(
      {
        // Signs as the app account. The key never leaves this page.
        signer: connectSigner(account.seed),
        network: { network: account.network },
        // The account's pool is funded for two tickets. Without this the
        // Client would try to fund more from an account that holds only a
        // fee float.
        ...CONNECT_CLIENT_CONFIG,
        spendGuard: ticketSpendGuard,
        storage: catalogStorage,
        stores: { journal: localStorageJournal() },
      },
      signal,
    )
    unlocks.set(client, unlock)
    return client
  } catch (err) {
    unlock()
    throw err
  }
}

/** How long `stopClient` waits for payments still being sent. */
const STOP_WAIT_MS = 15_000

/**
 * Stops `client` once the payments it is sending are sent, and frees the
 * account for another tab.
 *
 * It waits only for payments already under way. An answer still running, or
 * one just stopped (after a Stop the SDK reads on for up to 10 s for the
 * node's receipt, which the payment needs), has not started its payment yet:
 * await `chat.idle()` first. A payment still unsent after the wait, or a
 * ticket closed before its receipt was read, is left to the journal: the next
 * Client finishes it, refunding a ticket with no receipt once it expires.
 */
export async function stopClient(client: Client): Promise<void> {
  try {
    await client.waitSettles(AbortSignal.timeout(STOP_WAIT_MS)).catch(() => {})
    await client.close()
  } finally {
    unlocks.get(client)?.()
    unlocks.delete(client)
  }
}
