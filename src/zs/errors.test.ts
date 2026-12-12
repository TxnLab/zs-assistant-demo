import { ProviderError, ZsError, type ZsErrorInit } from '@txnlab/zerosignal'

import { AccountInUseError } from './client'
import { errorLine } from './errors'
import { SlotsHeldError } from './slots'

const zs = (init: Partial<ZsErrorInit> & Pick<ZsErrorInit, 'kind'>) =>
  new ZsError({ code: '', message: '', ...init })

describe('errorLine', () => {
  it('asks for money when the account can’t pay', () => {
    expect(errorLine(zs({ kind: 'funds', code: 'wallet_unfunded' }))).toMatch(
      /^The app’s account can’t pay.*Add money/,
    )
  })

  it('says earlier payments are still being settled for mbr_pool_exhausted, without promising seconds', () => {
    const line = errorLine(zs({ kind: 'busy', code: 'mbr_pool_exhausted' }))
    expect(line).toMatch(/still being settled/)
    expect(line).toMatch(/in a minute/)
    expect(line).not.toMatch(/seconds/)
  })

  describe('when earlier tickets hold every slot', () => {
    it('says why, until about when, and that nothing is needed', () => {
      const freeAt = new Date(2026, 11, 10, 15, 42).getTime()
      const time = new Date(freeAt).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
      })
      const line = errorLine(new SlotsHeldError(freeAt))
      expect(line).toMatch(
        /^Earlier answers were cut off before they could be paid for/,
      )
      expect(line).toContain(`held until about ${time}.`)
      expect(line).toMatch(
        /They free themselves; nothing is needed from you\.$/,
      )
    })

    it('says until the tickets expire when the journal can’t tell', () => {
      expect(errorLine(new SlotsHeldError(null))).toContain(
        'held until their tickets expire.',
      )
    })
  })

  it('names the per-answer cap for spend_cap, and the free refusal too', () => {
    const line = errorLine(
      zs({ kind: 'spend_cap', code: 'spend_cap_exceeded' }),
    )
    expect(line).toMatch(/\$0\.25/)
    expect(line).toMatch(/never free/)
  })

  it('says the assistant is open in another tab', () => {
    expect(errorLine(new AccountInUseError())).toBe(
      'The assistant is open in another tab of this browser. Close that tab, or use the assistant there.',
    )
  })

  it('suggests a new chat when the conversation is too long', () => {
    expect(errorLine(zs({ kind: 'context_exceeded' }))).toMatch(
      /Start a new chat/,
    )
  })

  it.each(['busy', 'unreachable', 'no_route', 'upstream'] as const)(
    'offers to try again for %s',
    (kind) => {
      expect(errorLine(zs({ kind }))).toMatch(/[Tt]ry again/)
    },
  )

  it('quotes the provider, cut to one line', () => {
    const err = zs({
      kind: 'upstream',
      code: 'upstream_error',
      cause: new ProviderError('x', 'rate\nlimited'),
    })
    expect(errorLine(err)).toBe(
      'The model’s provider failed: “rate limited”. Try again in a moment.',
    )
  })

  it('adds that money set aside comes back by itself when the turn paid', () => {
    const line = errorLine(
      zs({ kind: 'interrupted', code: 'stream_interrupted', paid: true }),
    )
    expect(line).toBe(
      'The answer was cut off. Try again. Anything set aside for it is settled or returned by itself.',
    )
  })

  it('says Stopped for the user’s Stop, an abort, or a cancel before paying', () => {
    expect(
      errorLine(zs({ kind: 'interrupted', paid: true }), { stopped: true }),
    ).toBe('Stopped.')
    expect(errorLine(new DOMException('gone', 'AbortError'))).toBe('Stopped.')
    expect(errorLine(zs({ kind: 'interrupted', code: 'canceled' }))).toBe(
      'Stopped.',
    )
  })

  it('has a line for anything else', () => {
    expect(errorLine(new Error('?'))).toBe(
      'Something went wrong. Try again in a moment.',
    )
    expect(errorLine(zs({ kind: 'internal' }))).toBe(
      'Something went wrong. Try again in a moment.',
    )
  })
})
