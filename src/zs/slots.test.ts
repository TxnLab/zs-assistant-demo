import { ZsError } from '@txnlab/zerosignal'

import {
  DEFAULT_TICKET_LIFE_MS,
  REFUND_GRACE_MS,
  SETTLE_WAIT_MS,
  TicketSlots,
  delay,
  isPoolFull,
  poolRetryWait,
  refundHoldUntil,
  slotsFor,
} from './slots'
import { deferred } from './testing'

/** Whether `p` has settled, after pending microtasks run. */
async function isDone(p: Promise<unknown>): Promise<boolean> {
  let done = false
  void p.then(
    () => (done = true),
    () => (done = true),
  )
  for (let i = 0; i < 10; i++) await Promise.resolve()
  return done
}

describe('TicketSlots', () => {
  afterEach(() => vi.useRealTimers())

  it('gives out as many slots as it has without waiting', async () => {
    const slots = new TicketSlots(2)
    expect(await isDone(slots.take())).toBe(true)
    expect(await isDone(slots.take())).toBe(true)
    expect(slots.held).toBe(2)
    expect(await isDone(slots.take())).toBe(false)
  })

  it('makes the next turn wait until a slot’s turn settles', async () => {
    const slots = new TicketSlots(2)
    const first = deferred()
    ;(await slots.take()).release(first.promise)
    ;(await slots.take()).release(new Promise(() => {}))
    const onWait = vi.fn()
    const third = slots.take(undefined, onWait)
    expect(await isDone(third)).toBe(false)
    expect(onWait).toHaveBeenCalledTimes(1)
    first.resolve()
    expect(await isDone(third)).toBe(true)
    expect(onWait).toHaveBeenCalledTimes(1)
  })

  it('takes whichever slot frees first, not only the oldest', async () => {
    const slots = new TicketSlots(2)
    const second = deferred()
    ;(await slots.take()).release(new Promise(() => {}))
    ;(await slots.take()).release(second.promise)
    const third = slots.take()
    second.resolve()
    expect(await isDone(third)).toBe(true)
  })

  it('counts a slot held while its turn runs, before release', async () => {
    const slots = new TicketSlots(1)
    const slot = await slots.take()
    const next = slots.take()
    expect(await isDone(next)).toBe(false)
    slot.release(Promise.resolve())
    expect(await isDone(next)).toBe(true)
  })

  it('frees a slot whose settle rejects', async () => {
    const slots = new TicketSlots(1)
    ;(await slots.take()).release(Promise.reject(new Error('submit failed')))
    expect(await isDone(slots.take())).toBe(true)
  })

  it('frees the slot of a turn that never paid, whose wait resolves at once', async () => {
    const slots = new TicketSlots(1)
    const onWait = vi.fn()
    const settled = Promise.resolve({ settlement: { kind: '' } })
    ;(await slots.take()).release(settled)
    await settled
    await slots.take(undefined, onWait)
    expect(onWait).not.toHaveBeenCalled()
  })

  it('gives up on a stuck settle at SETTLE_WAIT_MS, not before', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(1)
    ;(await slots.take()).release(new Promise(() => {}))
    const next = slots.take()
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS - 1)
    expect(await isDone(next)).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await isDone(next)).toBe(true)
    // The stuck one is dropped: the turn after does not wait for it again.
    expect(slots.held).toBe(1)
  })

  it('gives up on two stuck settles at once, so two waiting turns both go', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(2)
    ;(await slots.take()).release(new Promise(() => {}))
    ;(await slots.take()).release(new Promise(() => {}))
    const a = slots.take()
    const b = slots.take()
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS - 1)
    expect(await isDone(a)).toBe(false)
    expect(await isDone(b)).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await isDone(a)).toBe(true)
    expect(await isDone(b)).toBe(true)
    expect(slots.held).toBe(2)
  })

  it('wakes every waiter when a stuck slot is given up on, and none takes a slot still held', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(1)
    ;(await slots.take()).release(new Promise(() => {}))
    const a = slots.take()
    await vi.advanceTimersByTimeAsync(10_000)
    const b = slots.take()
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS - 10_000)
    expect(await isDone(a)).toBe(true)
    // b saw the stuck slot go, and found a's turn holding the only one. Its
    // turn is running, so b waits for it however long it takes.
    await vi.advanceTimersByTimeAsync(10 * SETTLE_WAIT_MS)
    expect(await isDone(b)).toBe(false)
    expect(slots.held).toBe(1)
    ;(await a).release(Promise.resolve())
    expect(await isDone(b)).toBe(true)
  })

  it('holds a slot to its refund time, past SETTLE_WAIT_MS, then frees it', async () => {
    vi.useFakeTimers()
    const slots = new TicketSlots(1)
    const until = Date.now() + 8 * 60_000
    ;(await slots.take()).release(Promise.resolve(), until)
    const next = slots.take()
    await vi.advanceTimersByTimeAsync(8 * 60_000 - 1)
    expect(await isDone(next)).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await isDone(next)).toBe(true)
  })

  it('stops waiting when the signal aborts', async () => {
    const slots = new TicketSlots(1)
    ;(await slots.take()).release(new Promise(() => {}))
    const stop = new AbortController()
    const next = slots.take(stop.signal)
    stop.abort(new Error('stopped'))
    await expect(next).rejects.toThrow('stopped')
    // The aborted take held nothing.
    expect(slots.held).toBe(1)
  })

  it('refuses at once when the signal has already aborted', async () => {
    const slots = new TicketSlots(2)
    await expect(
      slots.take(AbortSignal.abort(new Error('gone'))),
    ).rejects.toThrow('gone')
  })
})

describe('refundHoldUntil', () => {
  afterEach(() => vi.useRealTimers())

  it('is the ticket’s expiry plus the refund grace', () => {
    const expires = new Date('2026-12-10T12:05:00Z')
    expect(refundHoldUntil(expires)).toBe(expires.getTime() + REFUND_GRACE_MS)
  })

  it('assumes a default ticket life from now when the expiry is unknown', () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T12:00:00Z') })
    expect(refundHoldUntil(null)).toBe(
      Date.now() + DEFAULT_TICKET_LIFE_MS + REFUND_GRACE_MS,
    )
  })
})

describe('slotsFor', () => {
  it('is one gate per Client, sized by its concurrentSlots', async () => {
    const client = { config: { concurrentSlots: 1 } } as Parameters<
      typeof slotsFor
    >[0]
    expect(slotsFor(client)).toBe(slotsFor(client))
    await slotsFor(client).take()
    expect(await isDone(slotsFor(client).take())).toBe(false)
  })
})

describe('pool-full helpers', () => {
  const full = (retryAfter?: number) =>
    new ZsError({
      kind: 'busy',
      code: 'mbr_pool_exhausted',
      message: '',
      retryAfter,
    })

  it('isPoolFull is only mbr_pool_exhausted', () => {
    expect(isPoolFull(full())).toBe(true)
    expect(
      isPoolFull(
        new ZsError({ kind: 'busy', code: 'operators_busy', message: '' }),
      ),
    ).toBe(false)
    expect(isPoolFull(new Error('mbr_pool_exhausted'))).toBe(false)
  })

  it('poolRetryWait takes the error’s retryAfter, else 2 s', () => {
    expect(poolRetryWait(full(500))).toBe(500)
    expect(poolRetryWait(full())).toBe(2000)
  })

  it('delay rejects with the signal’s reason', async () => {
    const stop = new AbortController()
    const d = delay(10_000, stop.signal)
    stop.abort(new Error('stop'))
    await expect(d).rejects.toThrow('stop')
  })
})
