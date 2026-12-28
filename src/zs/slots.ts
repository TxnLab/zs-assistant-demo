/**
 * Pacing paid turns to the grant's ticket slots.
 *
 * Every paid turn holds one slot of the grant from the moment its payment
 * opens until its ticket is closed on chain. A Connect grant has a few
 * (`CONNECT_TICKET_SLOTS`): its key may have that many tickets open, and its
 * deposit backs that many.
 *
 * A turn whose receipt the page verified closes its ticket a few seconds
 * after the answer ends, when the page's settle lands. A paid turn that ended
 * without a verified receipt has nothing to settle with: Stop pressed before
 * the receipt was read, a reload, a stream that broke. The node still
 * finishes and posts its claim alone, and the ticket holds its slot until its
 * deadline, when the node lapses it. The node sets the ticket's life (five
 * minutes by default, longer where an operator chose so). So one cut-off
 * answer costs the grant a slot until then, and enough of them stop it
 * answering. That is why Stop lets a paid stream finish in the background
 * (`turn.ts`): what it costs is bounded by the turn's output limit; what it
 * saves is the slot.
 *
 * A node that went away for good claims and lapses nothing. The app's key
 * holds no coin to send that refund with, so the ticket keeps its slot until
 * the user ends it: ZeroSignal does so when the app connects again, and offers
 * it under Settings → App accounts.
 *
 * The SDK does not queue for a free slot: a turn opened while every slot is
 * held fails with `grant_key_too_many_tickets`. So every turn takes a slot here
 * first, which does three things:
 *
 * - It counts this page's own turns, from passing the gate until their
 *   payment is sent, so the rounds of an answer that looks things up queue
 *   behind each other, and only those when the chain can't be read.
 * - It asks the chain how many tickets the app's key has open. A held slot
 *   outlives the page that held it: after a reload nothing in memory knows of
 *   the tickets the last page left open, but the escrow counts them. When
 *   they fill the grant, the turn waits for a settling ticket to land, and
 *   fails with SlotsHeldError, before anything is sent, if none does.
 * - It asks the chain how many the grant lets it open. A node refuses a ticket
 *   past that, whatever this page was built to expect.
 *
 * One gate per Client, because the slots belong to the grant the Client pays
 * from.
 */
import { type Client, type TicketRecord, isZsError } from '@txnlab/zerosignal'
import { CONNECT_TICKET_SLOTS } from '@txnlab/zerosignal/connect'

/**
 * How long a turn waits for a slot held on chain to free before giving up,
 * and how long after a turn's stream ends its slot is kept for a settle that
 * has not returned. A settling ticket frees within a round or two (about 3 s
 * each on Algorand); this bounds the rest, so nothing can hang the chat.
 * Freeing a slot here too soon is safe: the chain is read before every turn,
 * and a refusal for want of a slot moves no money.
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
 * How long past its expiry a held ticket is expected to free: the node lapses
 * its own claim at the deadline, the expiry plus the escrow's settlement grace
 * (100 s unless the escrow was deployed with another).
 */
export const LAPSE_ALLOWANCE_MS = 2 * 60_000

/**
 * How many times a turn that still found every slot held is sent again: the
 * chain read can be a round behind the grant. Each retry waits the error's
 * `retryAfter` (2 s), so three cover a slow round.
 */
export const SLOTS_FULL_RETRIES = 3
const SLOTS_FULL_WAIT_MS = 2_000

/**
 * Every slot was held when this turn tried to open: the key had as many
 * tickets open as it may, or the grant's deposit backed no more.
 */
export function isSlotsFull(err: unknown): boolean {
  return (
    isZsError(err) &&
    (err.code === 'grant_key_too_many_tickets' ||
      err.code === 'grant_deposit_too_low')
  )
}

/** How long to wait before sending a turn that found every slot held again. */
export function slotsFullWait(err: unknown): number {
  return (isZsError(err) && err.retryAfter) || SLOTS_FULL_WAIT_MS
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

/** The grant's tickets as the chain counts them. */
export interface SlotCount {
  /** Tickets the app's key has open on chain now. */
  open: number
  /** Tickets it may have open, those among them. */
  allowed: number
}

/** What the gate reads. */
export interface SlotsChain {
  /** The grant's tickets on chain now. Rejects when unreadable. */
  readCount(signal?: AbortSignal): Promise<SlotCount>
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

/** What the gate needs of a Client. */
type PayingClient = Pick<Client, 'config' | 'grant'>

/** The chain as the Client reads its own grant. The journal is the one it sweeps. */
export function clientChain(client: PayingClient): SlotsChain {
  const cfg = client.config
  return {
    async readCount(signal) {
      const reading = await client.grant(signal)
      if (!reading) throw new Error('The Client pays from no grant')
      const { grant, key } = reading
      // Switched off. No ticket can open, which the turn's own error says.
      if (!grant || !key) return { open: 0, allowed: 0 }
      const open = Number(key.openTickets)
      const allowed = Math.min(
        Number(key.maxOpenTickets),
        open + Number(grant.freeSlots),
      )
      return { open, allowed }
    },
    async freeAt(live) {
      const journal = cfg.stores.journal
      const payer = cfg.signer?.address
      if (!journal || !payer) return null
      const rows = await journal.list(payer, cfg.network)
      return heldUntil(rows, Date.now(), live)
    },
  }
}

/** What `readSlots` answers. */
export interface SlotsReading {
  /**
   * The app's slots: as many tickets as the grant lets it open, up to
   * CONNECT_TICKET_SLOTS, or all of those when it lets it open none.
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
 * The app's slots as the chain counts them, and when a held one frees. The
 * same read the gate makes before each turn. Rejects only when the chain can't
 * be read.
 */
export async function readSlots(
  client: PayingClient,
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
    const count = await this.#chain.readCount(signal)
    const size = this.#sizeOf(count)
    return {
      size,
      open: count.open,
      freeAt: count.open >= size ? await this.#freeAt() : null,
    }
  }

  /**
   * Waits until the chain has room for one more ticket, then holds a slot.
   * `onWait` is called once if it has to wait. Rejects with the signal's
   * reason, or with SlotsHeldError when earlier tickets alone hold every slot
   * for SETTLE_WAIT_MS.
   */
  async take(signal?: AbortSignal, onWait?: () => void): Promise<Slot> {
    const giveUpAt = Date.now() + this.#waitMs
    let waited = false
    for (;;) {
      signal?.throwIfAborted()
      let count: SlotCount | null
      try {
        count = await this.#chain.readCount(signal)
      } catch (err) {
        signal?.throwIfAborted()
        // A read that fails must not stop the answer: the grant itself is the
        // authority, and a turn refused for want of a slot costs nothing and
        // is sent again (`ask`). Only this page's own turns are counted then,
        // against all the slots: a failed read never shrinks the gate.
        console.warn('Could not read the grant’s open tickets:', err)
        count = null
      }
      const size = this.#sizeOf(count)
      // From the check to the hold nothing is awaited, so two turns waiting
      // at once can't both take the last slot: the second to look counts the
      // first.
      const mine = this.#live()
      const room =
        count === null
          ? mine.length < size
          : count.open + this.#notYetCounted(mine) < size
      if (room) return this.#slotOf(this.#hold())
      // Give up only when earlier tickets hold every slot by themselves. A paid
      // turn of this page's frees its slot when it settles, and one still
      // being read (a stopped one included) settles when its stream ends,
      // however long that is.
      const paid = mine.filter((h) => h.paidAt !== null).length
      if (
        count !== null &&
        count.open - paid >= size &&
        Date.now() >= giveUpAt
      ) {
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
   * The slots to give out: as many as the grant allows, up to this gate's.
   * Unread, all of them. So is a grant that allows none, mostly one switched
   * off: the turn's own refusal then says why at once, where zero slots here
   * would wait out SETTLE_WAIT_MS first.
   */
  #sizeOf(count: SlotCount | null): number {
    return count !== null && count.allowed >= 1
      ? Math.min(this.#size, count.allowed)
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
   * would send a turn the grant refuses; counting a landed one twice makes the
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
 * The one gate for `client`'s grant. A test brings the `chain` it reads, and
 * the `size`, the first time.
 */
export function slotsFor(
  client: PayingClient,
  chain?: SlotsChain,
  size = CONNECT_TICKET_SLOTS,
): TicketSlots {
  let gate = gates.get(client)
  if (!gate) {
    gate = new TicketSlots(size, chain ?? clientChain(client))
    gates.set(client, gate)
  }
  return gate
}
