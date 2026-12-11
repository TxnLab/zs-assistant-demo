import type { AssistantModel } from '../../zs'
import {
  countWord,
  formatBalance,
  formatClock,
  formatCost,
  formatExactBalance,
  formatTokens,
  parseAmount,
  rateLabel,
  rateShort,
  shortAddress,
  statusWords,
} from './format'

describe('parseAmount', () => {
  it.each([
    ['0.50', 500_000n],
    ['$2', 2_000_000n],
    ['1.234567', 1_234_567n],
    ['9999', 9_999_000_000n],
    [' 3. ', 3_000_000n],
  ])('%j is %s microUSDC', (text, micro) => {
    expect(parseAmount(text)).toEqual({ ok: true, micro })
  })

  it.each(['', 'abc', '-1', '1.2345678', '10000', '1,000', '.5'])(
    'rejects %j',
    (text) => {
      expect(parseAmount(text)).toEqual({
        ok: false,
        error: 'Enter an amount in dollars, like 0.50.',
      })
    },
  )

  it('rejects zero', () => {
    expect(parseAmount('0.00')).toEqual({
      ok: false,
      error: 'Enter an amount above zero.',
    })
  })
})

describe('formatBalance', () => {
  it('shows dollars and cents, rounded down', () => {
    expect(formatBalance(4_219_999n)).toBe('$4.21')
    expect(formatBalance(0n)).toBe('$0.00')
    expect(formatBalance(1_234_560_000n)).toBe('$1,234.56')
    expect(formatBalance(9_999n)).toBe('$0.00')
  })
})

describe('formatCost', () => {
  it('is four decimals, "under" below a ten-thousandth, and says when unknown', () => {
    expect(formatCost(2140)).toBe('$0.0021')
    expect(formatCost(100)).toBe('$0.0001')
    expect(formatCost(99)).toBe('under $0.0001')
    expect(formatCost(0)).toBe('nothing paid')
    expect(formatCost(null)).toBe('cost not known yet')
  })
})

it('formats tokens and addresses', () => {
  expect(formatTokens({ input: 14212, output: 388 })).toBe(
    '14,212 tokens in, 388 out',
  )
  expect(shortAddress('Q7ZK2N4XWLRV5HMEJ3TCYBUPDA6FG2SQ5NK7WXR4L')).toBe(
    'Q7ZK2N…XR4L',
  )
  expect(shortAddress('SHORT')).toBe('SHORT')
})

it('words every status, and none while the answer streams', () => {
  expect(statusWords('settling')).toBe(
    'Waiting for the last answer’s payment to settle…',
  )
  expect(statusWords('finding-node')).toBe('Finding a node…')
  expect(statusWords('waiting')).toBe('Waiting for the answer…')
  expect(statusWords('thinking')).toBe('Thinking…')
  expect(statusWords('looking-up')).toBe('Looking things up…')
  expect(statusWords('answering')).toBeNull()
})

it('writes a model’s rates compactly', () => {
  const m = {
    inputUsdPer1m: 0.1,
    outputUsdPer1m: 0.035,
  } as AssistantModel
  expect(rateShort(m)).toBe('$0.10/$0.035')
  expect(rateLabel(m)).toBe('$0.10 in · $0.035 out per 1M tokens')
})

describe('formatExactBalance', () => {
  it.each([
    [462_713n, '0.462713 USDC'],
    [0n, '0.000000 USDC'],
    [3n, '0.000003 USDC'],
    [1_234_500_000n, '1,234.500000 USDC'],
  ])('%s microUSDC is %j', (micro, text) => {
    expect(formatExactBalance(micro)).toBe(text)
  })
})

describe('formatClock', () => {
  it('is hours and minutes, no seconds', () => {
    const text = formatClock(new Date(2026, 11, 10, 8, 39, 41).getTime())
    expect(text).toMatch(/8.39/)
    expect(text).not.toMatch(/41/)
  })
})

describe('countWord', () => {
  it('spells small counts and leaves large ones as digits', () => {
    expect(countWord(2)).toBe('two')
    expect(countWord(12)).toBe('12')
  })
})
