/** Small wordings the assistant panel shares. Pure, so each is tested alone. */
import type { AssistantModel, Status } from '../../zs'

/** The connect form's amount: dollars, as microUSDC (USDC base units). */
export function parseAmount(
  text: string,
): { ok: true; micro: bigint } | { ok: false; error: string } {
  const t = text.trim().replace(/^\$/, '')
  // Up to $9,999.999999: USDC has six decimals, and more than that is a typo
  // for an account that pays cents per answer.
  if (!/^\d{1,4}(\.\d{0,6})?$/.test(t)) {
    return { ok: false, error: 'Enter an amount in dollars, like 0.50.' }
  }
  const [whole, fraction = ''] = t.split('.')
  const micro = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
  if (micro === 0n) return { ok: false, error: 'Enter an amount above zero.' }
  return { ok: true, micro }
}

/** A balance in microUSDC as dollars and cents: 420000n -> "$0.42". */
export function formatBalance(micro: bigint): string {
  // Rounded down: a balance shown must never be more than the account holds.
  const cents = micro / 10_000n
  const dollars = cents / 100n
  return `$${dollars.toLocaleString('en-US')}.${String(cents % 100n).padStart(2, '0')}`
}

/**
 * A balance to the last unit: 462713n -> "0.462713 USDC". Answers cost a
 * fraction of a cent, so the dollars and cents alone can't be checked
 * against them.
 */
export function formatExactBalance(micro: bigint): string {
  const whole = micro / 1_000_000n
  const fraction = String(micro % 1_000_000n).padStart(6, '0')
  return `${whole.toLocaleString('en-US')}.${fraction} USDC`
}

/** A time later today, as the reader's clock shows it: "8:39 AM". */
export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** What an answer cost:"$0.0021", "under $0.0001", or that it is unknown. */
export function formatCost(micro: number | null): string {
  if (micro === null) return 'cost not known yet'
  if (micro === 0) return 'nothing paid'
  if (micro < 100) return 'under $0.0001'
  return `$${(micro / 1e6).toFixed(4)}`
}

const count = new Intl.NumberFormat('en-US')

export function formatTokens(t: { input: number; output: number }): string {
  return `${count.format(t.input)} tokens in, ${count.format(t.output)} out`
}

/** "ABCD…WXYZ": enough to recognise an address, with the full one in a title. */
export function shortAddress(address: string): string {
  return address.length <= 12
    ? address
    : `${address.slice(0, 6)}…${address.slice(-4)}`
}

/** A running answer's status in plain words; none while the text streams. */
export function statusWords(status: Status): string | null {
  switch (status) {
    case 'settling':
      return 'Waiting for the last answer’s payment to settle…'
    case 'finding-node':
      return 'Finding a node…'
    case 'waiting':
      return 'Waiting for the answer…'
    case 'thinking':
      return 'Thinking…'
    case 'looking-up':
      return 'Looking things up…'
    case 'answering':
      return null
  }
}

/** A rate per million tokens, short: 0.1 -> "$0.10", 2.5 -> "$2.50", 0.035 -> "$0.035". */
function rate(usd: number): string {
  const two = usd.toFixed(2)
  return Number(two) === usd ? `$${two}` : `$${Number(usd.toPrecision(2))}`
}

/** A model's rates for the picker: "$0.10 in · $0.40 out per 1M". */
export function rateLabel(m: AssistantModel): string {
  return `${rate(m.inputUsdPer1m)} in · ${rate(m.outputUsdPer1m)} out per 1M tokens`
}

/** The same, for a menu option: "$0.10/$0.40". */
export function rateShort(m: AssistantModel): string {
  return `${rate(m.inputUsdPer1m)}/${rate(m.outputUsdPer1m)}`
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six']

/** A small count in words: 2 -> "two". */
export function countWord(n: number): string {
  return WORDS[n] ?? String(n)
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}
