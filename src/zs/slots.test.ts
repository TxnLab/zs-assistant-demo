import { type TicketJournal, ZsError } from '@txnlab/zerosignal'
import { CONNECT_TICKET_SLOTS } from '@txnlab/zerosignal/connect'

import {
  LAPSE_ALLOWANCE_MS,
  OPEN_LANDS_MS,
  POLL_MS,
  SETTLE_WAIT_MS,
  type SlotsChain,
  SlotsHeldError,
  TicketSlots,
  clientChain,
  delay,
  heldUntil,
  isSlotsFull,
  readSlots,
  slotsFor,
  slotsFullWait,
} from './slots'
import { deferred, emptyChain } from './testing'

/** Whether `p` has settled, after pending microtasks run. */
async function isDone(p: Promise<unknown>): Promise<boolean> {
  let done = false
  void p.then(
    () => (done = true),
    () => (done = true),
  )
  for (let i = 0; i < 20; i++) await Promise.resolve()
  return done
}

/**
 * A chain whose count is `open()` each time it is read, and whose grant allows
 * `allowed` tickets.
 */
function chainOf(
  open: () => number,
  freeAt: number | null = null,
  allowed = 1_000,
) {
  const chain = {
    readCount: vi.fn<SlotsChain['readCount']>(async () => ({
      open: open(),
      allowed,
    })),
    freeAt: vi.fn<SlotsChain['freeAt']>(async () => freeAt),
  }
  return chain satisfies SlotsChain
}

const never = () => new Promise<void>(() => {})

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('TicketSlots: this page’s own turns', () => {
  it('gives out as many slots as it has without waiting', async () => {
    const slots = new TicketSlots(2, emptyChain())
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(true)
    expect(slots.held).toBe(2)
    expect(await isDone(slots.take())).toBe(false)
  })

  it('makes the next turn wait until a slot’s turn settles', async () => {
    const slots = new TicketSlots(2, emptyChain())
    const first = deferred()
    ;(await slots.take()).release(first.promise)
    ;(await slots.take()).release(never())
    const onWait = vi.fn()
    const third = slots.take(undefined, onWait)
    expect(await isDone(third)).toBe(false)
    expect(onWait).toHaveBeenCalledTimes(1)
    first.resolve()
    expect(await isDone(third)).toBe(true)
    expect(onWait).toHaveBeenCalledTimes(1)
  })

  it('frees a slot whose settle rejects', async () => {
    const slots = new TicketSlots(1, emptyChain())
    ;(await slots.take()).release(Promise.reject(new Error('submit failed')))
    expect(await isDone(slots.take())).toBe(true)
  })

  it('gives up on a stuck settle SETTLE_WAIT_MS after the stream’s read ends, not after release', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(1, emptyChain())
    const readEnd = deferred()
    ;(await slots.take()).release(never(), readEnd.promise)
    const next = slots.take()
    // A stopped turn still being read keeps its slot however long it takes.
    await vi.advanceTimersByTimeAsync(3 * SETTLE_WAIT_MS)
    expect(await isDone(next)).toBe(false)
    readEnd.resolve()
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS - 1)
    expect(await isDone(next)).toBe(false)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(await isDone(next)).toBe(true)
  })

  it('stops waiting when the signal aborts, holding nothing', async () => {
    const slots = new TicketSlots(1, emptyChain())
    ;(await slots.take()).release(never())
    const stop = new AbortController()
    const next = slots.take(stop.signal)
    stop.abort(new Error('stopped'))
    await expect(next).rejects.toThrow('stopped')
    expect(slots.held).toBe(1)
  })

  it('refuses at once when the signal has already aborted', async () => {
    const slots = new TicketSlots(2, emptyChain())
    await expect(
      slots.take(AbortSignal.abort(new Error('gone'))),
    ).rejects.toThrow('gone')
  })
})

describe('TicketSlots: the chain', () => {
  it('reads the chain once, and goes, when it has a slot free', async () => {
    const chain = chainOf(() => 1)
    const onWait = vi.fn()
    const slot = new TicketSlots(2, chain).take(undefined, onWait)
    expect(await isDone(slot)).toBe(true)
    expect(chain.readCount).toHaveBeenCalledTimes(1)
    expect(onWait).not.toHaveBeenCalled()
  })

  it('waits, reading every POLL_MS, while held tickets fill the grant, and goes once one lands', async () => {
    vi.useFakeTimers()
    const counts = [2, 2, 1]
    const chain = chainOf(() => counts.shift() ?? 1)
    const onWait = vi.fn()
    const slot = new TicketSlots(2, chain).take(undefined, onWait)
    expect(await isDone(slot)).toBe(false)
    expect(onWait).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(await isDone(slot)).toBe(false)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(await isDone(slot)).toBe(true)
    expect(chain.readCount).toHaveBeenCalledTimes(3)
    expect(onWait).toHaveBeenCalledTimes(1)
  })

  it('fails with SlotsHeldError, the journal’s time in it, once the grant stays full for SETTLE_WAIT_MS', async () => {
    vi.useFakeTimers()
    const freeAt = Date.now() + 50 * 60_000
    const slots = new TicketSlots(
      2,
      chainOf(() => 2, freeAt),
    )
    const slot = slots.take()
    const caught = slot.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS - 1)
    expect(await isDone(slot)).toBe(false)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    const err = await caught
    expect(err).toBeInstanceOf(SlotsHeldError)
    expect((err as SlotsHeldError).freeAt).toBe(freeAt)
    expect(slots.held).toBe(0)
  })

  it('asks the journal without the tickets of this page’s own live turns', async () => {
    let open = 0
    const chain = chainOf(() => open, 123)
    const slots = new TicketSlots(2, chain)
    const gone = await slots.take()
    gone.paid('t-gone')
    gone.release(Promise.resolve())
    const live = await slots.take()
    live.paid('t-live')
    await Promise.resolve()
    open = 2
    expect((await slots.read()).freeAt).toBe(123)
    expect(chain.freeAt).toHaveBeenLastCalledWith(new Set(['t-live']))
  })

  it('gives freeAt null when the journal can’t be read', async () => {
    vi.useFakeTimers()
    const chain = chainOf(() => 2)
    chain.freeAt.mockRejectedValue(new Error('storage blocked'))
    const slot = new TicketSlots(2, chain).take().catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS + POLL_MS)
    expect(((await slot) as SlotsHeldError).freeAt).toBeNull()
  })

  it('does not give up while a paid turn of this page’s is still being read', async () => {
    vi.useFakeTimers()
    let open = 2
    const slots = new TicketSlots(
      2,
      chainOf(() => open),
    )
    // Through the gate earlier, when the chain had room.
    open = 0
    const reading = await slots.take()
    reading.paid('t1')
    const readEnd = deferred()
    const settle = deferred()
    reading.release(settle.promise, readEnd.promise)
    open = 2
    const next = slots.take()
    await vi.advanceTimersByTimeAsync(3 * SETTLE_WAIT_MS)
    expect(await isDone(next)).toBe(false)
    readEnd.resolve()
    settle.resolve()
    open = 1
    await vi.advanceTimersByTimeAsync(0)
    expect(await isDone(next)).toBe(true)
  })

  it('stops polling when the signal aborts, holding nothing', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(
      2,
      chainOf(() => 2),
    )
    const stop = new AbortController()
    const caught = slots.take(stop.signal).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(POLL_MS / 2)
    stop.abort(new Error('stopped'))
    expect(((await caught) as Error).message).toBe('stopped')
    expect(slots.held).toBe(0)
  })

  it('rejects with the Stop that lands during a read that then fails, holding nothing', async () => {
    const stop = new AbortController()
    const chain = chainOf(() => 0)
    chain.readCount.mockImplementation(async () => {
      stop.abort(new Error('stopped'))
      throw new Error('aborted read')
    })
    const slots = new TicketSlots(2, chain)
    await expect(slots.take(stop.signal)).rejects.toThrow('stopped')
    expect(slots.held).toBe(0)
  })

  it('lets one of two turns waiting at once take the last slot, and the other when it frees', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(
      2,
      chainOf(() => 1),
    )
    const a = slots.take()
    const b = slots.take()
    await vi.advanceTimersByTimeAsync(0)
    const done = [await isDone(a), await isDone(b)]
    expect(done.filter(Boolean)).toHaveLength(1)
    const [first, second] = done[0] ? [a, b] : [b, a]
    ;(await first).release(Promise.resolve())
    await vi.advanceTimersByTimeAsync(0)
    expect(await isDone(second)).toBe(true)
    await expect(second).resolves.toBeDefined()
  })

  describe('when the chain can’t be read', () => {
    const failing = () => {
      const chain = chainOf(() => 0)
      chain.readCount.mockRejectedValue(new Error('algod down'))
      return chain
    }

    it('goes ahead, and says so', async () => {
      expect(await isDone(new TicketSlots(2, failing()).take())).toBe(true)
      expect(console.warn).toHaveBeenCalled()
    })

    it('still caps this page’s turns at the gate’s slots', async () => {
      vi.useFakeTimers()
      const slots = new TicketSlots(2, failing())
      const first = await slots.take()
      await slots.take()
      const third = slots.take()
      await vi.advanceTimersByTimeAsync(3 * SETTLE_WAIT_MS)
      expect(await isDone(third)).toBe(false)
      first.release(Promise.resolve())
      await vi.advanceTimersByTimeAsync(0)
      expect(await isDone(third)).toBe(true)
    })
  })

  it('counts its own turn that has not paid, which the chain can’t show yet', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(
      2,
      chainOf(() => 1),
    )
    const first = await slots.take()
    const second = slots.take()
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(await isDone(second)).toBe(false)
    first.release(Promise.resolve())
    await vi.advanceTimersByTimeAsync(0)
    expect(await isDone(second)).toBe(true)
  })

  it('counts its own turn that paid within OPEN_LANDS_MS, and not after, when the chain does', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(
      2,
      chainOf(() => 1),
    )
    const first = await slots.take()
    first.paid('t1')
    const second = slots.take()
    await vi.advanceTimersByTimeAsync(OPEN_LANDS_MS - POLL_MS)
    expect(await isDone(second)).toBe(false)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(await isDone(second)).toBe(true)
  })

  it('sends the next round as soon as the last one’s settle is sent, not a poll later', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(
      2,
      chainOf(() => 1),
    )
    const last = await slots.take()
    last.paid('t1')
    const settle = deferred()
    last.release(settle.promise)
    const next = slots.take()
    expect(await isDone(next)).toBe(false)
    settle.resolve()
    expect(await isDone(next)).toBe(true)
  })
})

describe('TicketSlots: what the grant allows', () => {
  it('gives out only what the grant allows, when that is less than the gate has', async () => {
    const slots = new TicketSlots(
      4,
      chainOf(() => 0, null, 2),
    )
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(false)
    expect(slots.held).toBe(2)
  })

  it('fails with SlotsHeldError once earlier tickets alone are as many as the grant allows', async () => {
    vi.useFakeTimers()
    const freeAt = Date.now() + 50 * 60_000
    const slots = new TicketSlots(
      4,
      chainOf(() => 2, freeAt, 2),
    )
    const slot = slots.take()
    const caught = slot.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS - 1)
    expect(await isDone(slot)).toBe(false)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    const err = await caught
    expect(err).toBeInstanceOf(SlotsHeldError)
    expect((err as SlotsHeldError).freeAt).toBe(freeAt)
    expect(slots.held).toBe(0)
  })

  it('caps the slots at the gate’s when the grant allows more', async () => {
    const slots = new TicketSlots(
      2,
      chainOf(() => 0, null, 5),
    )
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(false)
  })

  it('gives out all the gate’s slots when the read fails, however few the last read allowed', async () => {
    const chain = chainOf(() => 0, null, 1)
    const slots = new TicketSlots(3, chain)
    expect(await isDone(slots.take())).toBe(true)
    chain.readCount.mockRejectedValue(new Error('algod down'))
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(false)
    expect(slots.held).toBe(3)
  })

  it('gives out all the gate’s slots, and never gives up, when the grant allows none', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(
      2,
      chainOf(() => 0, null, 0),
    )
    const onWait = vi.fn()
    expect(await isDone(slots.take(undefined, onWait))).toBe(true)
    expect(await isDone(slots.take(undefined, onWait))).toBe(true)
    expect(onWait).not.toHaveBeenCalled()
    const third = slots.take()
    const caught = third.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(3 * SETTLE_WAIT_MS)
    expect(await isDone(third)).toBe(false)
    expect(await isDone(caught)).toBe(false)
  })
})

describe('heldUntil', () => {
  const now = Date.parse('2026-12-10T12:00:00Z')
  const at = (min: number) => now + min * 60_000
  const row = (
    ticketId: string,
    expiresAt: number,
    status: 'open' | 'settle_pending' = 'open',
  ) => ({ ticketId, status, expiresAt })

  it('is the first open row’s expiry plus the lapse allowance', () => {
    expect(heldUntil([row('a', at(50)), row('b', at(20))], now)).toBe(
      at(20) + LAPSE_ALLOWANCE_MS,
    )
  })

  it('leaves out settling rows, this page’s live tickets, and times past', () => {
    expect(
      heldUntil(
        [
          row('settling', at(5), 'settle_pending'),
          row('mine', at(10)),
          row('past', at(-20)),
          row('held', at(30)),
        ],
        now,
        new Set(['mine']),
      ),
    ).toBe(at(30) + LAPSE_ALLOWANCE_MS)
    expect(heldUntil([row('past', at(-20))], now)).toBeNull()
    expect(heldUntil([], now)).toBeNull()
  })
})

describe('clientChain', () => {
  const network = { key: 'mainnet', escrowAppId: 3_000n }
  const clientWith = (journal?: Partial<TicketJournal>) =>
    ({
      config: {
        signer: { address: 'PAYER' },
        network,
        stores: { journal },
      },
    }) as unknown as Parameters<typeof clientChain>[0]
  const reading = (reading: unknown) => {
    const grant = vi.fn(async () => reading)
    const client = { ...clientWith(), grant } as unknown as Parameters<
      typeof clientChain
    >[0]
    return { chain: clientChain(client), grant }
  }

  it('reads the Client’s own grant, passing the signal on', async () => {
    const { chain, grant } = reading({
      grant: { freeSlots: 2n },
      key: { openTickets: 2n, maxOpenTickets: 4n },
    })
    const signal = new AbortController().signal
    expect(await chain.readCount(signal)).toEqual({ open: 2, allowed: 4 })
    expect(grant).toHaveBeenCalledExactlyOnceWith(signal)
  })

  it.each([
    ['the key’s own limit', 9n, 4n, 4],
    ['what the deposit still backs, the open ones included', 1n, 4n, 3],
    ['the open ones alone, once the deposit backs no more', 0n, 4n, 2],
    ['the deposit, for a key with no limit', 3n, 2n ** 64n - 1n, 5],
  ])('allows %s', async (_what, freeSlots, maxOpenTickets, allowed) => {
    const { chain } = reading({
      grant: { freeSlots },
      key: { openTickets: 2n, maxOpenTickets },
    })
    expect(await chain.readCount()).toEqual({ open: 2, allowed })
  })

  it.each([
    ['the grant is closed', { grant: null, key: null }],
    ['the key is gone', { grant: { freeSlots: 4n }, key: null }],
  ])('allows none when %s', async (_what, on) => {
    expect(await reading(on).chain.readCount()).toEqual({ open: 0, allowed: 0 })
  })

  it('fails, never counting, for a Client that pays from no grant', async () => {
    await expect(reading(undefined).chain.readCount()).rejects.toThrow(
      'pays from no grant',
    )
  })

  it('reads freeAt from the Client’s journal, for its payer and network', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-10T12:00:00Z') })
    const expiresAt = Date.now() + 60 * 60_000
    const list = vi.fn(async () => [
      { ticketId: 'held', status: 'open', expiresAt },
      { ticketId: 'mine', status: 'open', expiresAt: expiresAt - 30 * 60_000 },
    ])
    const chain = clientChain(
      clientWith({ list } as unknown as Partial<TicketJournal>),
    )
    expect(await chain.freeAt(new Set(['mine']))).toBe(
      expiresAt + LAPSE_ALLOWANCE_MS,
    )
    expect(list).toHaveBeenCalledWith('PAYER', network)
  })
})

describe('readSlots', () => {
  const clientWith = (size: number, chain: SlotsChain) => {
    const client = {} as Parameters<typeof slotsFor>[0]
    slotsFor(client, chain, size)
    return client
  }

  it('says the size and the chain’s count, and no time while a slot is free', async () => {
    expect(
      await readSlots(
        clientWith(
          2,
          chainOf(() => 1, 123),
        ),
      ),
    ).toEqual({
      size: 2,
      open: 1,
      freeAt: null,
    })
  })

  it('says when a slot frees once every slot is held', async () => {
    expect(
      await readSlots(
        clientWith(
          2,
          chainOf(() => 2, 123),
        ),
      ),
    ).toEqual({
      size: 2,
      open: 2,
      freeAt: 123,
    })
  })

  it('says what the grant allows, when that is less than the gate has, and when they are all held', async () => {
    expect(
      await readSlots(
        clientWith(
          4,
          chainOf(() => 2, 123, 2),
        ),
      ),
    ).toEqual({
      size: 2,
      open: 2,
      freeAt: 123,
    })
  })

  it('says the gate’s slots when the grant allows more, or none', async () => {
    expect(
      await readSlots(
        clientWith(
          2,
          chainOf(() => 1, 123, 5),
        ),
      ),
    ).toEqual({ size: 2, open: 1, freeAt: null })
    expect(
      await readSlots(
        clientWith(
          2,
          chainOf(() => 0, 123, 0),
        ),
      ),
    ).toEqual({ size: 2, open: 0, freeAt: null })
  })

  it('rejects when the chain can’t be read', async () => {
    const chain = chainOf(() => 0)
    chain.readCount.mockRejectedValue(new Error('algod down'))
    await expect(readSlots(clientWith(2, chain))).rejects.toThrow('algod down')
  })
})

describe('slotsFor', () => {
  it('is one gate per Client, with the slots a Connect grant has', async () => {
    const client = {} as Parameters<typeof slotsFor>[0]
    expect(slotsFor(client, emptyChain())).toBe(slotsFor(client))
    for (let i = 0; i < CONNECT_TICKET_SLOTS; i++) await slotsFor(client).take()
    expect(await isDone(slotsFor(client).take())).toBe(false)
  })
})

describe('slots-full helpers', () => {
  const full = (code: string, retryAfter?: number) =>
    new ZsError({ kind: 'busy', code, message: '', retryAfter })

  it('isSlotsFull is only the grant’s two refusals for want of a slot', () => {
    expect(isSlotsFull(full('grant_key_too_many_tickets'))).toBe(true)
    expect(isSlotsFull(full('grant_deposit_too_low'))).toBe(true)
    expect(isSlotsFull(full('operators_busy'))).toBe(false)
    expect(isSlotsFull(full('grant_balance_too_low'))).toBe(false)
    expect(isSlotsFull(new Error('grant_key_too_many_tickets'))).toBe(false)
  })

  it('slotsFullWait takes the error’s retryAfter, else 2 s', () => {
    expect(slotsFullWait(full('grant_key_too_many_tickets', 500))).toBe(500)
    expect(slotsFullWait(full('grant_key_too_many_tickets'))).toBe(2000)
  })

  it('delay rejects with the signal’s reason', async () => {
    const stop = new AbortController()
    const d = delay(10_000, stop.signal)
    stop.abort(new Error('stop'))
    await expect(d).rejects.toThrow('stop')
  })
})
