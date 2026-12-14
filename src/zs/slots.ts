/**
 * Pacing paid turns to the account's ticket slots.
 *
 * Every paid turn holds one slot of the account's prepaid pool from the
 * moment its payment opens until its ticket is closed on chain. A Connect
 * account has a few (`CONNECT_TICKET_SLOTS`, as `concurrentSlots` in
 * `CONNECT_CLIENT_CONFIG`).
 *
 * A turn whose receipt the page verified closes its ticket a few seconds
 * after the answer ends, when the page's settle lands. A paid turn that ended
 * without a verified receipt has nothing to settle with: Stop pressed before
 * the receipt was read, a reload, a stream that broke. The node still
 * finishes and posts its claim alone. The SDK's sweep echoes a
 * lone claim only when it is $0, since the page has no receipt to check a
 * larger one against, so a lone claim for anything more holds its slot until
 * the ticket's deadline, when it lapses to the node (by the node, or by the
 * sweep `DEFAULT_LAPSE_FALLBACK_MS` later). The node sets the ticket's life
 * (five minutes by default, longer where an operator chose so). So one cut-off
 * answer costs the account a slot until then, and enough of them stop it
 * answering. That is why Stop lets a paid stream finish
 * in the background (`turn.ts`): what it costs is bounded by the turn's output
 * limit; what it saves is the slot.
 *
 * The SDK does not queue for a free slot: a turn opened while every slot is
 * held fails with `mbr_pool_exhausted`. So every turn takes a slot here first,
 * which does two things:
 *
 * - It counts this page's own turns, from passing the gate until their
 *   payment is sent, so the rounds of an answer that looks things up queue
 *   behind each other, and only those when the chain can't be read.
 * - It asks the chain how many tickets the account has open. A held slot
 *   outlives the page that held it: after a reload nothing in memory knows of
 *   the tickets the last page left open, but the escrow counts them. When
 *   they fill the pool, the turn waits for a settling ticket to land, and
 *   fails with SlotsHeldError, before anything is sent, if none does.
 * - It asks the chain how many tickets the pool backs. The pool holds what
 *   its last approval or top-up paid for, which can be fewer slots than the
 *   Client's `concurrentSlots`, and the node refuses a ticket past what the
 *   pool backs. So the gate gives out what the pool backs, up to
 *   `concurrentSlots`.
 *
 * One gate per Client, because the slots belong to the account the Client
 * pays from.
 */
import {
  type Client,
  type TicketRecord,
  chainAlgod,
  isZsError,
  simulateEscrowReads,
} from '@txnlab/zerosignal'

/**
 * How long a turn waits for a slot held on chain to free before giving up,
 * and how long after a turn's stream ends its slot is kept for a settle that
 * has not returned. A settling ticket frees within a round or two (about 3 s
 * each on Algorand); this bounds the rest, so nothing can hang the chat.
 * Freeing a slot here too soon is safe: the chain is read before every turn,
 * and a pool-full refusal moves no money.
 */
export const SETTLE_WAIT_MS = 30_000

/** How often a waiting turn reads the chain again. */
export const POLL_MS = 2_000

/**
 * How long after `payment.committed` a ticket is assumed to show in the
 * chain's count. The event fires when algod accepts the open, which lands a
 * round or two later; until then the gate counts the turn itself.
 */
export const OPEN_LANDS_MS = 10_000

/**
 * How long each of a chain read's two requests may take before the read
 * counts as failed, so a read can take twice this.
 */
const READ_TIMEOUT_MS = 5_000

/**
 * How long past its expiry a held ticket is expected to free: the node lapses
 * its own claim at the deadline, the expiry plus the escrow's settlement grace
 * (100 s unless the escrow was deployed with another). The sweep's
 * DEFAULT_LAPSE_FALLBACK_MS is only for a node that doesn't.
 */
export const LAPSE_ALLOWANCE_MS = 2 * 60_000

/**
 * How many times a turn that still found every slot held is sent again: the
 * chain read can be a round behind the pool. Each retry waits the error's
 * `retryAfter` (2 s), so three cover a slow round.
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

/**
 * Every slot is held by earlier tickets, and none freed while the turn
 * waited. Nothing was sent. `freeAt` (ms since the epoch) is when the first
 * is expected to free, or null when the journal can't say.
 */
export class SlotsHeldError extends Error {
  name = 'SlotsHeldError'
  readonly freeAt: number | null
  constructor(freeAt: number | null) {
    super('Every ticket slot is held by an earlier ticket')
    this.freeAt = freeAt
  }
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

/**
 * Settles with `p`, or rejects with the signal's reason as soon as it aborts,
 * so a Stop is immediate even when `p` ignores its signal. `p` runs on, and
 * its result is dropped.
 */
export function untilAborted<T>(
  p: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return p
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(resolve, reject).finally(() =>
      signal.removeEventListener('abort', onAbort),
    )
  })
}

/** The account's pool as the chain counts it. */
export interface PoolCount {
  /** Tickets the account has open on chain now. */
  open: number
  /** Tickets the pool's deposit backs, the open ones among them. */
  backed: number
}

/** What the gate reads. */
export interface SlotsChain {
  /** The account's pool on chain now. Rejects when unreadable. */
  readPool(signal?: AbortSignal): Promise<PoolCount>
  /**
   * When the first held ticket is expected to free, or null. `live` names
   * the tickets of this page's own turns, which free when they settle.
   */
  freeAt(live?: ReadonlySet<string>): Promise<number | null>
}

/**
 * An estimate of when the first ticket the journal still holds open frees:
 * its expiry plus LAPSE_ALLOWANCE_MS. Left out: `settle_pending` rows, whose
 * settle frees them in seconds; the `live` tickets of this page's own turns;
 * and times already past, which say nothing about how long is left.
 */
export function heldUntil(
  rows: readonly Pick<TicketRecord, 'ticketId' | 'status' | 'expiresAt'>[],
  now: number,
  live: ReadonlySet<string> = new Set(),
): number | null {
  const times = rows
    .filter((r) => r.status === 'open' && !live.has(r.ticketId))
    .map((r) => r.expiresAt + LAPSE_ALLOWANCE_MS)
    .filter((t) => Number.isFinite(t) && t > now)
  return times.length > 0 ? Math.min(...times) : null
}

/**
 * The chain as the Client's own config reaches it: simulated calls of the
 * escrow's `payerDeposit`, which answers the pool's balance and its open
 * tickets, and `mbrForTicket`, what one ticket locks of that balance, in one
 * read (two requests: the params, and the simulate). The journal is the one
 * the Client sweeps.
 */
export function clientChain(client: Pick<Client, 'config'>): SlotsChain {
  const cfg = client.config
  const payer = cfg.signer?.address
  let algod: ReturnType<typeof chainAlgod> | undefined
  return {
    async readPool(signal) {
      if (!payer) throw new Error('The Client has no Algorand signer')
      algod ??= chainAlgod(cfg)
      const { values } = await simulateEscrowReads(
        algod,
        cfg.network.escrowAppId,
        [
          { method: 'payerDeposit', args: [payer], accounts: [payer] },
          { method: 'mbrForTicket' },
        ],
        { signal, timeoutMs: READ_TIMEOUT_MS },
      )
      // (uint64 µALGO on deposit, uint64 live ticket boxes), then the uint64
      // µALGO one ticket box locks. An answer of any other shape is a failed
      // read, never a count, and so is a box that costs nothing, which would
      // back tickets without end.
      const [deposit, ticketMbr] = values
      if (
        !Array.isArray(deposit) ||
        deposit.length !== 2 ||
        typeof deposit[0] !== 'bigint' ||
        typeof deposit[1] !== 'bigint'
      ) {
        throw new Error('payerDeposit did not answer (uint64,uint64)')
      }
      if (typeof ticketMbr !== 'bigint' || ticketMbr <= 0n) {
        throw new Error('mbrForTicket did not answer a uint64 above 0')
      }
      // The deposit still holds what the open tickets lock, so it backs them
      // as well as the ones still to open (the SDK's planMbrDeposit counts
      // the pool's slots the same way).
      return {
        open: Number(deposit[1]),
        backed: Number(deposit[0] / ticketMbr),
      }
    },
    async freeAt(live) {
      const journal = cfg.stores.journal
      if (!journal || !payer) return null
      const rows = await journal.list(payer, cfg.network)
      return heldUntil(rows, Date.now(), live)
    },
  }
}

/** What `readSlots` answers. */
export interface SlotsReading {
  /**
   * The account's slots: as many as its pool backs, up to the Client's
   * `concurrentSlots`, or all of those when the pool backs none.
   */
  size: number
  /** Tickets open on chain now. */
  open: number
  /**
   * When `open >= size`: when the first held slot is expected to free, by
   * this page's ticket journal (ms since the epoch). Null otherwise, or when
   * the journal has no row to tell.
   */
  freeAt: number | null
}

/**
 * The account's slots as the chain counts them, and when a held one frees.
 * The same read the gate makes before each turn. Rejects only when the chain
 * can't be read.
 */
export async function readSlots(
  client: Pick<Client, 'config'>,
  signal?: AbortSignal,
): Promise<SlotsReading> {
  return slotsFor(client).read(signal)
}

/** A turn of this page's that is through the gate. */
interface Held {
  /** When its payment was committed; null until then. */
  paidAt: number | null
  ticketId: string | null
  isFree: boolean
  /** Resolves when the slot is free. */
  freed: Promise<void>
  /** Frees the slot, waking every turn waiting for one. */
  free: () => void
}

/** A slot this turn holds. */
export interface Slot {
  /** The turn's payment is committed: its ticket will show on chain. */
  paid(ticketId: string): void
  /**
   * Hands the slot back once `settled` resolves or rejects, or SETTLE_WAIT_MS
   * after `readEnd` does, whichever is first. Pass the turn's `settled`,
   * which resolves at once for a turn that never paid, and the end of its
   * stream's read (`settled` when absent): a stopped turn is read on in the
   * background, and its settle can't be late before its stream has ended.
   */
  release(settled: Promise<unknown>, readEnd?: Promise<unknown>): void
}

export class TicketSlots {
  readonly #size: number
  readonly #chain: SlotsChain
  readonly #waitMs: number
  #held: Held[] = []

  constructor(size: number, chain: SlotsChain, waitMs = SETTLE_WAIT_MS) {
    this.#size = size
    this.#chain = chain
    this.#waitMs = waitMs
  }

  /** This page's turns through the gate and holding a slot now. */
  get held(): number {
    return this.#live().length
  }

  /** The chain's count, and the journal's time when it is full. */
  async read(signal?: AbortSignal): Promise<SlotsReading> {
    const pool = await this.#chain.readPool(signal)
    const size = this.#sizeOf(pool)
    return {
      size,
      open: pool.open,
      freeAt: pool.open >= size ? await this.#freeAt() : null,
    }
  }

  /**
   * Waits until the chain has room for one more ticket, then holds a slot.
   * `onWait` is called once if it has to wait. Rejects with the signal's
   * reason, or with SlotsHeldError when earlier tickets alone keep the pool
   * full for SETTLE_WAIT_MS.
   */
  async take(signal?: AbortSignal, onWait?: () => void): Promise<Slot> {
    const giveUpAt = Date.now() + this.#waitMs
    let waited = false
    for (;;) {
      signal?.throwIfAborted()
      let pool: PoolCount | null
      try {
        pool = await this.#chain.readPool(signal)
      } catch (err) {
        signal?.throwIfAborted()
        // A read that fails must not stop the answer: the pool itself is the
        // authority, and a turn it refuses as full costs nothing and is sent
        // again (`ask`). Only this page's own turns are counted then, against
        // the Client's slots: a failed read never shrinks the gate.
        console.warn('Could not read the account’s open tickets:', err)
        pool = null
      }
      const size = this.#sizeOf(pool)
      // From the check to the hold nothing is awaited, so two turns waiting
      // at once can't both take the last slot: the second to look counts the
      // first.
      const mine = this.#live()
      const room =
        pool === null
          ? mine.length < size
          : pool.open + this.#notYetCounted(mine) < size
      if (room) return this.#slotOf(this.#hold())
      // Give up only when earlier tickets fill the pool by themselves. A paid
      // turn of this page's frees its slot when it settles, and one still
      // being read (a stopped one included) settles when its stream ends,
      // however long that is.
      const paid = mine.filter((h) => h.paidAt !== null).length
      if (pool !== null && pool.open - paid >= size && Date.now() >= giveUpAt) {
        throw new SlotsHeldError(await this.#freeAt())
      }
      if (!waited) onWait?.()
      waited = true
      // Read again after a poll, or sooner when one of this page's turns
      // hands its slot back: the next round of an answer then goes as soon
      // as the last one's settle is sent.
      await Promise.race([delay(POLL_MS, signal), ...mine.map((h) => h.freed)])
    }
  }

  #live(): Held[] {
    this.#held = this.#held.filter((h) => !h.isFree)
    return this.#held
  }

  /**
   * The slots to give out: as many as the pool backs, up to the Client's.
   * Unread, the Client's. So is a pool that backs none: the SDK says why a
   * turn can't open on it, where zero slots here would wait out
   * SETTLE_WAIT_MS and blame tickets that aren't there.
   */
  #sizeOf(pool: PoolCount | null): number {
    return pool !== null && pool.backed >= 1
      ? Math.min(this.#size, pool.backed)
      : this.#size
  }

  #freeAt(): Promise<number | null> {
    const live = new Set(
      this.#live().flatMap((h) => (h.ticketId ? [h.ticketId] : [])),
    )
    return this.#chain.freeAt(live).catch(() => null)
  }

  /**
   * This page's turns through the gate that the chain's count may not
   * include yet: one that hasn't paid will open a ticket, and one that paid
   * in the last OPEN_LANDS_MS may not have landed. Missing an unlanded one
   * would send a turn the pool refuses; counting a landed one twice makes the
   * next turn wait, up to OPEN_LANDS_MS after it paid (a question asked just
   * after a Stop, while the stopped turn is read on).
   */
  #notYetCounted(mine: readonly Held[]): number {
    const now = Date.now()
    return mine.filter(
      (h) => h.paidAt === null || now - h.paidAt < OPEN_LANDS_MS,
    ).length
  }

  #hold(): Held {
    let resolve!: () => void
    const held: Held = {
      paidAt: null,
      ticketId: null,
      isFree: false,
      freed: new Promise<void>((r) => (resolve = r)),
      free: () => {
        held.isFree = true
        resolve()
      },
    }
    this.#held.push(held)
    return held
  }

  #slotOf(held: Held): Slot {
    const waitMs = this.#waitMs
    let released = false
    return {
      paid(ticketId) {
        held.paidAt ??= Date.now()
        held.ticketId ??= ticketId
      },
      release(settled, readEnd = settled) {
        if (released) return
        released = true
        let timer: ReturnType<typeof setTimeout> | undefined
        const free = () => {
          clearTimeout(timer)
          held.free()
        }
        settled.then(free, free)
        // A settle that never returns must not hold its slot for good: the
        // chain is read before the next turn anyway.
        const ended = () => {
          if (!held.isFree) timer = setTimeout(held.free, waitMs)
        }
        readEnd.then(ended, ended)
      },
    }
  }
}

const gates = new WeakMap<object, TicketSlots>()

/**
 * The one gate for `client`'s account, capped by its `concurrentSlots`,
 * reading `chain` (the Client's own, unless a test brings one) once made.
 */
export function slotsFor(
  client: Pick<Client, 'config'>,
  chain?: SlotsChain,
): TicketSlots {
  let gate = gates.get(client)
  if (!gate) {
    gate = new TicketSlots(
      client.config.concurrentSlots,
      chain ?? clientChain(client),
    )
    gates.set(client, gate)
  }
  return gate
}
