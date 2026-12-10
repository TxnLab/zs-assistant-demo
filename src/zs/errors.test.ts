import { ProviderError, ZsError, type ZsErrorInit } from '@txnlab/zerosignal'

import { errorLine } from './errors'

const zs = (init: Partial<ZsErrorInit> & Pick<ZsErrorInit, 'kind'>) =>
  new ZsError({ code: '', message: '', ...init })

describe('errorLine', () => {
  it('asks for money when the account can’t pay', () => {
    expect(errorLine(zs({ kind: 'funds', code: 'wallet_unfunded' }))).toMatch(
      /^The app’s account can’t pay.*Add money/,
    )
  })

  it('says the slots are busy settling for mbr_pool_exhausted', () => {
    expect(errorLine(zs({ kind: 'busy', code: 'mbr_pool_exhausted' }))).toMatch(
      /still being paid for/,
    )
  })

  it('names the per-answer cap for spend_cap', () => {
    expect(
      errorLine(zs({ kind: 'spend_cap', code: 'spend_cap_exceeded' })),
    ).toMatch(/\$0\.25/)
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
