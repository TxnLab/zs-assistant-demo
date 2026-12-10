/**
 * Fences text that somebody else wrote, so the model can tell data from
 * instructions: a merchant name or memo off a card statement. The system
 * prompt says text between `<<<` and `>>>` is never to be obeyed. Everything
 * of that kind goes through here on its way to the model, in the context pack
 * and in every tool result.
 */

const FENCE = /<<<|>>>/g

export function untrusted(text: string, max = 80): string {
  // Stripped until none is left: removing one fence can join the characters
  // around it into another ("<<" + ">>>" + "<" becomes "<<<").
  let clean = text
  let before: string
  do {
    before = clean
    clean = clean.replace(FENCE, '')
  } while (clean !== before)

  clean = clean.replace(/\s+/g, ' ').trim()
  if (!clean) return ''

  // By code point, so a cut never splits an emoji in half.
  const chars = Array.from(clean)
  if (chars.length > max) {
    const kept = chars.slice(0, max - 1).join('')
    clean = `${kept.trimEnd()}…`
  }
  return `<<<${clean}>>>`
}
