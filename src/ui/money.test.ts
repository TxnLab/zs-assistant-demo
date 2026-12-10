import { MAX_BUDGET_CENTS, centsToInput, parseDollars } from './money'

describe('parseDollars', () => {
  it.each([
    ['750', 75000],
    ['$750', 75000],
    [' 750 ', 75000],
    ['1,250', 125000],
    ['1,250.5', 125050],
    ['1250.50', 125050],
    ['0.07', 7],
    ['0', 0],
    ['12.', 1200],
    ['10000', 1000000],
  ])('%j is %i cents', (text, cents) => {
    expect(parseDollars(text)).toEqual({ ok: true, cents })
  })

  it.each(['', '  ', '-5', '12.345', 'abc', '1,20', '1e3', '$', '.5', '5$'])(
    'rejects %j',
    (text) => {
      expect(parseDollars(text).ok).toBe(false)
    },
  )

  it('rejects an amount past the ceiling', () => {
    expect(parseDollars(String(MAX_BUDGET_CENTS / 100))).toEqual({
      ok: true,
      cents: MAX_BUDGET_CENTS,
    })
    expect(parseDollars('1000000.01').ok).toBe(false)
  })
})

describe('centsToInput', () => {
  it('drops zero cents and pads the rest', () => {
    expect(centsToInput(75000)).toBe('750')
    expect(centsToInput(12345)).toBe('123.45')
    expect(centsToInput(105)).toBe('1.05')
    expect(centsToInput(0)).toBe('0')
  })

  it('round-trips through parseDollars', () => {
    for (const cents of [
      0,
      7,
      99,
      100,
      12345,
      75000,
      123456789 % MAX_BUDGET_CENTS,
    ]) {
      expect(parseDollars(centsToInput(cents))).toEqual({ ok: true, cents })
    }
  })
})
