import { ProviderError, ZsError, type ZsErrorInit } from '@txnlab/zerosignal'

import { GrantInUseError } from './client'
import { errorLine } from './errors'
import { SlotsHeldError } from './slots'

const zs = (init: Partial<ZsErrorInit> & Pick<ZsErrorInit, 'kind'>) =>
  new ZsError({ code: '', message: '', ...init })

describe('errorLine', () => {
  it('asks for money when there is too little left', () => {
    expect(
      errorLine(zs({ kind: 'funds', code: 'grant_balance_too_low' })),
    ).toMatch(/isn’t enough left.*Add money/)
  })

  it.each([
    'grant_not_found',
    'grant_revoked',
    'grant_key_not_found',
    'grant_key_revoked',
  ])('says the app is switched off, and to connect again, for %s', (code) => {
    const line = errorLine(zs({ kind: 'funds', code }))
    expect(line).toMatch(/switched off in ZeroSignal\. Connect again/)
    expect(line).not.toMatch(/Add money/)
  })

  // Kind `funds` too, and money would change nothing.
  it.each([
    ['grant_free_ticket', /None of the operators you picked .* right now/],
    ['grant_ticket_too_long', /longer than this app may.*Pick another model/],
    ['grant_expired', /A limit set on this app/],
    ['grant_key_expired', /A limit set on this app/],
    ['grant_daily_limit', /A limit set on this app/],
    ['grant_key_daily_limit', /A limit set on this app/],
    ['grant_key_total_limit', /A limit set on this app/],
    ['grant_key_ticket_limit', /A limit set on this app/],
  ])('doesn’t ask for money for %s', (code, says) => {
    const line = errorLine(zs({ kind: 'funds', code }))
    expect(line).toMatch(says)
    expect(line).not.toMatch(/Add money/)
  })

  it('says where to change the operators when none picked serves the model', () => {
    const line = errorLine(
      zs({ kind: 'funds', code: 'grant_operator_not_approved' }),
    )
    expect(line).toMatch(/operators you picked/)
    expect(line).toMatch(/Settings → App accounts/)
    expect(line).not.toMatch(/Add money/)
  })

  it.each(['grant_key_too_many_tickets', 'grant_deposit_too_low'])(
    'says earlier payments are still being settled for %s, without promising seconds',
    (code) => {
      const line = errorLine(zs({ kind: 'busy', code }))
      expect(line).toMatch(/still being settled/)
      expect(line).toMatch(/in a minute/)
      expect(line).not.toMatch(/seconds/)
    },
  )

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

    // A ticket whose node went away for good is past its time too, and only
    // the user can free it.
    it('says where to free them when the journal can’t tell', () => {
      const line = errorLine(new SlotsHeldError(null))
      expect(line).toMatch(/usually free themselves in minutes/)
      expect(line).toMatch(/Settings → App accounts/)
      expect(line).not.toMatch(/nothing is needed/)
    })
  })

  it('names the per-answer cap for spend_cap', () => {
    expect(
      errorLine(zs({ kind: 'spend_cap', code: 'spend_cap_exceeded' })),
    ).toMatch(/\$0\.25/)
  })

  it('says the assistant is open in another tab', () => {
    expect(errorLine(new GrantInUseError())).toBe(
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

  it('adds what becomes of money set aside when the turn paid', () => {
    const line = errorLine(
      zs({ kind: 'interrupted', code: 'stream_interrupted', paid: true }),
    )
    expect(line).toBe(
      'The answer was cut off. Try again. Money set aside for it is usually settled or returned within minutes.',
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
