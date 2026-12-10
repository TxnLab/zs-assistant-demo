/**
 * Pacing paid turns to the account's ticket slots.
 *
 * Every paid turn holds one slot of the account's prepaid pool from the
 * moment its payment opens until its ticket is closed on chain. A Connect
 * account has two (`CONNECT_CLIENT_CONFIG.concurrentSlots`). A turn with a
 * receipt closes its ticket by settling it, a few seconds after its answer
 * ends. A paid turn without one (the node failed, the stream broke, the
 * receipt never came) has nothing to settle with: its ticket closes minutes
 * later, by the node's own claim or by the SDK's refund, which the escrow
 * allows only after the ticket expires (`refundHoldUntil`).
 *
 * The SDK does not queue for a free slot: a turn opened while every slot is
 * held fails with `mbr_pool_exhausted`. An answer that looks things up is
 * several turns a few milliseconds apart, so without pacing its third turn
 * would open while the first two are still settling.
 *
 * So every turn takes a slot here first. One gate per Client, because the
 * slots belong to the account the Client pays from, and the next question
 * can start while the last answer's final turn is still settling.
 */
import { type Client, isZsError } from '@txnlab/zerosignal'

/**
 * How long a slot is held for a settle that has not returned. A settle
 * normally returns in seconds; this bounds a stuck one, so it can't hang the
 * chat. Freeing the slot anyway is safe: the worst case is
 * `mbr_pool_exhausted`, which moves no money and is retried below. A slot
 * held for a refund (`refundHoldUntil`) is held to its time instead.
 */
export const SETTLE_WAIT_MS = 30_000

/**
 * How many times a turn that still found every slot held is sent again. The
 * gate frees a slot once the settle is submitted, but the pool frees it only
 * once that lands, a round or so later (about 3 s on Algorand). Each retry
 * waits the error's `retryAfter` (2 s), so three cover a slow round.
 */
export const POOL_RETRIES = 3
const POOL_RETRY_WAIT_MS = 2_000

/**
 * How long past a ticket's expiry the SDK's refund of it can take to land:
 * the escrow's settlement grace, after which a refund is allowed (100 s
 * unless the escrow was deployed with another; the SDK reads it from chain
 * but exposes it on no event), the refund watchdog's 15 s margin, and a
 * round for the refund to land, rounded up. If the escrow's grace is longer,
 * the slot is freed here too early, and the next turn may find the pool full:
 * that moves no money and is retried. If the node's claim closes the ticket
 * first, the slot is held longer than it had to be. The pool is the
 * authority.
 */
export const REFUND_GRACE_MS = 3 * 60_000

/**
 * A ticket's life when the turn never said when it expires: a node's default
 * (five minutes after it is issued). A paid turn always says, so this is
 * only a backstop.
 */
export const DEFAULT_TICKET_LIFE_MS = 5 * 60_000

/**
 * When the slot of a paid turn with no receipt is free again: once the SDK's
 * refund watchdog can have refunded its ticket. `expiresAt` is the ticket's,
 * from `reserve.succeeded`.
 */
export function refundHoldUntil(expiresAt: Date | null): number {
  const expires = expiresAt?.getTime() ?? Date.now() + DEFAULT_TICKET_LIFE_MS
  return expires + REFUND_GRACE_MS
}

/** Every slot of the account's pool was held when this turn tried to open. */
export function isPoolFull(err: unknown): boolean {
  return isZsError(err) && err.code === 'mbr_pool_exhausted'
}

/** How long to wait before sending a pool-full turn again. */
export function poolRetryWait(err: unknown): number {
  return (isZsError(err) && err.retryAfter) || POOL_RETRY_WAIT_MS
}

/** Resolves after `ms`, or rejects with the signal's reason. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

interface Held {
  isFree: boolean
  /** Resolves when the slot is free. */
  freed: Promise<void>
  /** Frees the slot, waking every turn waiting for one. */
  free: () => void
}

/** A slot this turn holds. */
export interface Slot {
  /**
   * Hands the slot back once `settled` resolves or rejects, or SETTLE_WAIT_MS
   * after this call, whichever is first. Pass the turn's `wait()`; it
   * resolves at once for a turn that never paid. With `holdUntil` (ms since
   * the epoch), the slot is held until then instead, whatever `settled` does.
   */
  release(settled: Promise<unknown>, holdUntil?: number): void
}

export class TicketSlots {
  readonly #size: number
  readonly #waitMs: number
  #held: Held[] = []

  constructor(size: number, waitMs = SETTLE_WAIT_MS) {
    this.#size = size
    this.#waitMs = waitMs
  }

  /** Turns holding a slot now. */
  get held(): number {
    return this.#held.filter((h) => !h.isFree).length
  }

  /**
   * Waits until fewer than all slots are held, then holds one. `onWait` is
   * called once if it has to wait. Rejects with the signal's reason.
   */
  async take(signal?: AbortSignal, onWait?: () => void): Promise<Slot> {
    let waited = false
    for (;;) {
      signal?.throwIfAborted()
      this.#held = this.#held.filter((h) => !h.isFree)
      if (this.#held.length < this.#size) break
      if (!waited) onWait?.()
      waited = true
      // Every waiter wakes when any slot frees; the first to look takes it.
      await untilAborted(Promise.race(this.#held.map((h) => h.freed)), signal)
    }
    let resolve!: () => void
    const held: Held = {
      isFree: false,
      freed: new Promise<void>((r) => (resolve = r)),
      free: () => {
        held.isFree = true
        resolve()
      },
    }
    this.#held.push(held)
    const waitMs = this.#waitMs
    let released = false
    return {
      release(settled, holdUntil) {
        if (released) return
        released = true
        if (holdUntil !== undefined) {
          setTimeout(held.free, Math.max(0, holdUntil - Date.now()))
          return
        }
        // A settle that never returns must not hold its slot for good. The
        // pool itself is the authority, and a turn that finds it full is
        // retried.
        const timer = setTimeout(held.free, waitMs)
        const free = () => {
          clearTimeout(timer)
          held.free()
        }
        settled.then(free, free)
      },
    }
  }
}

/** Settles with `p`, or rejects with the signal's reason when it aborts. */
function untilAborted(p: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return p
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    void p.then(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    })
  })
}

const gates = new WeakMap<object, TicketSlots>()

/** The one gate for `client`'s account, sized by its `concurrentSlots`. */
export function slotsFor(client: Pick<Client, 'config'>): TicketSlots {
  let gate = gates.get(client)
  if (!gate) {
    gate = new TicketSlots(client.config.concurrentSlots)
    gates.set(client, gate)
  }
  return gate
}
