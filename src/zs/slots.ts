/**
 * Pacing paid turns to the account's ticket slots.
 *
 * Every paid turn holds one slot of the account's prepaid pool from the
 * moment its payment opens until it settles, a few seconds after its answer
 * ends. A Connect account has two (`CONNECT_CLIENT_CONFIG.concurrentSlots`).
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
 * How long a turn waits for an earlier one to settle before opening anyway.
 * A settle normally returns in seconds; this bounds a stuck one, so it can't
 * hang the chat. Opening anyway is safe: the worst case is
 * `mbr_pool_exhausted`, which costs nothing and is retried below.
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
  free: boolean
  freed: Promise<void>
}

/** A slot this turn holds. */
export interface Slot {
  /**
   * Hands the slot back once `settled` resolves or rejects. Pass the turn's
   * `wait()`; it resolves at once for a turn that never paid.
   */
  release(settled: Promise<unknown>): void
}

export class TicketSlots {
  readonly #size: number
  readonly #waitMs: number
  // Oldest first.
  #held: Held[] = []

  constructor(size: number, waitMs = SETTLE_WAIT_MS) {
    this.#size = size
    this.#waitMs = waitMs
  }

  /** Turns holding a slot now. */
  get held(): number {
    return this.#held.filter((h) => !h.free).length
  }

  /**
   * Waits until fewer than all slots are held, then holds one. `onWait` is
   * called once if it has to wait. Rejects with the signal's reason.
   */
  async take(signal?: AbortSignal, onWait?: () => void): Promise<Slot> {
    let waited = false
    for (;;) {
      signal?.throwIfAborted()
      this.#held = this.#held.filter((h) => !h.free)
      if (this.#held.length < this.#size) break
      if (!waited) onWait?.()
      waited = true
      const freed = Promise.race(this.#held.map((h) => h.freed))
      const settled = await within(freed, this.#waitMs, signal)
      // A settle that never returns must not hold its slot for good. The
      // oldest is given up on: the pool itself is the authority, and a turn
      // that finds it full is retried.
      if (!settled) this.#held[0].free = true
    }
    let freed!: () => void
    const held: Held = {
      free: false,
      freed: new Promise<void>((resolve) => (freed = resolve)),
    }
    this.#held.push(held)
    let released = false
    return {
      release(settled) {
        if (released) return
        released = true
        const free = () => {
          held.free = true
          freed()
        }
        settled.then(free, free)
      },
    }
  }
}

/** True if `p` settles within `ms`, false if not; rejects on abort. */
function within(
  p: Promise<void>,
  ms: number,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const done = (value: boolean) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => done(false), ms)
    signal?.addEventListener('abort', onAbort, { once: true })
    void p.then(() => done(true))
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
