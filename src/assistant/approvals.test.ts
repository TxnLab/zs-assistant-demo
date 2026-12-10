import { createApprovals } from './approvals'
import type { Proposal } from './approvals'

const budget: Proposal = {
  kind: 'set_budget',
  category: 'Dining',
  from: 33000,
  to: 30000,
}
const filing: Proposal = {
  kind: 'set_category',
  category: 'Dining',
  rows: [
    {
      id: 't0001',
      date: '2026-11-02',
      merchant: 'CHIPOTLE 2358',
      amountCents: 1200,
      from: null,
    },
  ],
}

describe('createApprovals', () => {
  it('starts empty', () => {
    expect(createApprovals().get()).toEqual([])
  })

  it('shows a request as a pending card until it is answered', () => {
    const approvals = createApprovals()
    void approvals.request(budget)
    expect(approvals.get()).toHaveLength(1)
    expect(approvals.get()[0].proposal).toBe(budget)
  })

  it('resolves true when approved, and the card goes away', async () => {
    const approvals = createApprovals()
    const answer = approvals.request(budget)
    approvals.resolve(approvals.get()[0].id, true)
    await expect(answer).resolves.toBe(true)
    expect(approvals.get()).toEqual([])
  })

  it('resolves false when declined', async () => {
    const approvals = createApprovals()
    const answer = approvals.request(filing)
    approvals.resolve(approvals.get()[0].id, false)
    await expect(answer).resolves.toBe(false)
    expect(approvals.get()).toEqual([])
  })

  it('keeps several cards in the order asked, each with its own id', async () => {
    const approvals = createApprovals()
    const a = approvals.request(budget)
    const b = approvals.request(filing)
    const [first, second] = approvals.get()
    expect(first.proposal).toBe(budget)
    expect(second.proposal).toBe(filing)
    expect(first.id).not.toBe(second.id)
    approvals.resolve(second.id, false)
    expect(approvals.get()).toEqual([first])
    approvals.resolve(first.id, true)
    await expect(a).resolves.toBe(true)
    await expect(b).resolves.toBe(false)
  })

  it('returns the same array until something changes', () => {
    const approvals = createApprovals()
    expect(approvals.get()).toBe(approvals.get())
    void approvals.request(budget)
    const one = approvals.get()
    expect(approvals.get()).toBe(one)
    approvals.resolve(one[0].id, true)
    expect(approvals.get()).not.toBe(one)
  })

  it('tells listeners about each change, and not after they leave', () => {
    const approvals = createApprovals()
    const listener = vi.fn()
    const off = approvals.subscribe(listener)
    void approvals.request(budget)
    expect(listener).toHaveBeenCalledTimes(1)
    approvals.resolve(approvals.get()[0].id, true)
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    void approvals.request(budget)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('ignores an id that is not pending, without telling listeners', () => {
    const approvals = createApprovals()
    const listener = vi.fn()
    approvals.subscribe(listener)
    approvals.resolve('nope', true)
    expect(listener).not.toHaveBeenCalled()
  })

  it('ignores a second answer to the same card', async () => {
    const approvals = createApprovals()
    const answer = approvals.request(budget)
    const { id } = approvals.get()[0]
    approvals.resolve(id, true)
    approvals.resolve(id, false)
    await expect(answer).resolves.toBe(true)
  })

  describe('with a signal', () => {
    it('rejects with the signal’s reason when aborted while waiting', async () => {
      const approvals = createApprovals()
      const listener = vi.fn()
      approvals.subscribe(listener)
      const controller = new AbortController()
      const answer = approvals.request(budget, controller.signal)
      expect(approvals.get()).toHaveLength(1)
      const reason = new Error('stopped')
      controller.abort(reason)
      await expect(answer).rejects.toBe(reason)
      expect(approvals.get()).toEqual([])
      expect(listener).toHaveBeenCalledTimes(2)
    })

    it('leaves the other cards alone when one is aborted', async () => {
      const approvals = createApprovals()
      const controller = new AbortController()
      const aborted = approvals.request(budget, controller.signal)
      void approvals.request(filing)
      controller.abort()
      await expect(aborted).rejects.toBeDefined()
      expect(approvals.get()).toHaveLength(1)
      expect(approvals.get()[0].proposal).toBe(filing)
    })

    it('shows no card for a signal that is already aborted', async () => {
      const approvals = createApprovals()
      const listener = vi.fn()
      approvals.subscribe(listener)
      const reason = new Error('already')
      const answer = approvals.request(budget, AbortSignal.abort(reason))
      await expect(answer).rejects.toBe(reason)
      expect(approvals.get()).toEqual([])
      expect(listener).not.toHaveBeenCalled()
    })

    it('does nothing when aborted after the user answered', async () => {
      const approvals = createApprovals()
      const controller = new AbortController()
      const answer = approvals.request(budget, controller.signal)
      approvals.resolve(approvals.get()[0].id, true)
      const listener = vi.fn()
      approvals.subscribe(listener)
      controller.abort()
      await expect(answer).resolves.toBe(true)
      expect(listener).not.toHaveBeenCalled()
    })

    it('ignores an answer to a card that was aborted', async () => {
      const approvals = createApprovals()
      const controller = new AbortController()
      const answer = approvals.request(budget, controller.signal)
      const { id } = approvals.get()[0]
      controller.abort()
      await expect(answer).rejects.toBeDefined()
      approvals.resolve(id, true)
      expect(approvals.get()).toEqual([])
    })
  })
})
