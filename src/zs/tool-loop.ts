/**
 * An answer that may look things up first: when the model asks for the app's
 * tools, the browser runs them and asks again with their results. Each round
 * is its own paid turn.
 */
import type { Client } from '@txnlab/zerosignal'

import { type Citation, withoutCitations } from './citations'
import { untilAborted } from './slots'
import { ask } from './turn'
import type {
  Activity,
  AskOptions,
  Charge,
  ChatMessage,
  Status,
  Tokens,
  Tool,
  ToolCall,
} from './types'

/**
 * Rounds of lookups before the model must answer. Generous, since each round
 * is a cheap turn: a stop for a model that never settles on an answer. The
 * round after the last is sent with `tool_choice: 'none'`.
 */
export const MAX_ROUNDS = 6

/** The most calls run from one round; the model is told the rest weren't. */
export const MAX_CALLS_PER_ROUND = 8

/** What the UI shows while an answer is under way. */
export interface Progress {
  status: Status
  /** The answer so far, every round's text, citations linked. */
  text: string
  /** Every lookup so far, in order: the app's tools and the node's web searches. */
  activity: readonly Activity[]
}

/** One of the app's tools the loop ran. */
export interface Lookup {
  name: string
  label: string
  args: Record<string, unknown>
  ok: boolean
}

/**
 * - `answered`: the model answered.
 * - `round-limit`: it was still looking things up after MAX_ROUNDS and was
 *   made to answer.
 * - `stopped`: the signal aborted (Stop). A round that had paid may still be
 *   read to its end in the background: `settled` gives its cost.
 * - `failed`: a turn failed; `error` says why.
 */
export type Ending = 'answered' | 'round-limit' | 'stopped' | 'failed'

export interface ToolAnswer {
  /** Every round's text, in order: a round can write text and call tools. */
  text: string
  citations: Citation[]
  activity: Activity[]
  lookups: Lookup[]
  /**
   * Every round's cost in microUSDC; null when a paid round's is unknown,
   * as a stopped round's is until `settled`.
   */
  cost: number | null
  /** Summed over the rounds that have a receipt; null when none has. */
  tokens: Tokens | null
  ended: Ending
  /** The last round stopped at its output limit. */
  truncated: boolean
  /** No round wrote any text. */
  empty: boolean
  error: unknown
  /**
   * Resolves once every round's payment is sent, with what they cost in all.
   * Never rejects.
   */
  settled: Promise<Charge>
}

export interface ToolLoopOptions extends Omit<
  AskOptions,
  'tools' | 'toolChoice' | 'onProgress'
> {
  tools: readonly Tool[]
  onProgress?: (progress: Progress) => void
}

/** Two rounds' text, as one. */
const joinParts = (a: string, b: string) =>
  [a.trim(), b.trim()].filter(Boolean).join('\n\n')

const addCost = (a: number | null, b: number | null) =>
  a === null || b === null ? null : a + b

function addTokens(a: Tokens | null, b: Tokens | null): Tokens | null {
  if (!a || !b) return a ?? b
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
  }
}

/** A call's arguments, or null when the model's JSON is not an object. */
function parseArgs(json: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(json || '{}')
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * Why a tool threw, on one line, for the model. Long enough for a refusal
 * that lists what is allowed; cut only to bound a runaway message.
 */
function reason(err: unknown): string {
  const text = err instanceof Error ? err.message || err.name : String(err)
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 500 ? `${line.slice(0, 499)}…` : line
}

/**
 * An answer from `opts.model`, which may call `opts.tools` for up to
 * MAX_ROUNDS rounds before it must answer. Rounds run one at a time, each
 * paced to the account's ticket slots by `ask`. Never throws: a failed turn
 * ends the answer with what it had, and a tool's failure is the model's to
 * read.
 */
export async function askWithTools(
  client: Client,
  opts: ToolLoopOptions,
): Promise<ToolAnswer> {
  const { tools, signal, onProgress } = opts
  const messages: ChatMessage[] = [...opts.messages]
  // Lookups of finished rounds and of tools run so far.
  const activity: Activity[] = []
  const lookups: Lookup[] = []
  const citations: Citation[] = []
  const settles: Promise<Charge>[] = []
  let textBefore = ''
  let cost: number | null = 0
  let tokens: Tokens | null = null

  const show = (
    status: Status,
    text: string,
    web: readonly Activity[] = [],
  ) => {
    // The listener is the UI's: its failure must not end the answer, which
    // may have paid turns still to read and tools still to answer.
    try {
      onProgress?.({ status, text, activity: [...activity, ...web] })
    } catch (err) {
      console.error('onProgress threw:', err)
    }
  }

  for (let round = 0; ; round++) {
    const last = round === MAX_ROUNDS
    const answer = await ask(client, {
      ...opts,
      messages,
      tools,
      // The model can't search when it must answer now, and web search adds
      // to what a turn sets aside.
      web: opts.web && !last,
      toolChoice: last ? 'none' : 'auto',
      onProgress: (p) => show(p.status, joinParts(textBefore, p.text), p.web),
    })
    settles.push(answer.settled)
    cost = addCost(cost, answer.cost)
    tokens = addTokens(tokens, answer.tokens)
    citations.push(...answer.citations)
    activity.push(...answer.web)
    const text = joinParts(textBefore, answer.text)

    const finish = (ended: Ending, error: unknown = null): ToolAnswer => ({
      text,
      citations,
      activity: [...activity],
      lookups,
      cost,
      tokens,
      ended,
      truncated: answer.truncated,
      empty: !error && !text,
      error,
      settled: Promise.all(settles).then((charges) =>
        charges.reduce(
          (all, c) => ({
            cost: addCost(all.cost, c.cost),
            tokens: addTokens(all.tokens, c.tokens),
          }),
          { cost: 0, tokens: null },
        ),
      ),
    })

    if (answer.error) {
      return finish(signal?.aborted ? 'stopped' : 'failed', answer.error)
    }
    if (last) return finish('round-limit')
    if (answer.toolCalls.length === 0) return finish('answered')
    if (signal?.aborted) return finish('stopped', signal.reason)

    textBefore = text
    messages.push({
      role: 'assistant',
      // Each round numbers its sources from 1: the next would misread these.
      content: withoutCitations(answer.text),
      tool_calls: answer.toolCalls,
    })
    show('looking-up', text)
    for (const [n, call] of answer.toolCalls.entries()) {
      const content = await runCall(call, n)
      messages.push({ role: 'tool', tool_call_id: call.id, content })
      // Before the next call, not only before the next turn: a Stop during
      // one tool must not start another, which may ask the user to approve
      // a change.
      if (signal?.aborted) return finish('stopped', signal.reason)
    }
  }

  /** Runs one call; whatever happens, the model gets text back. */
  async function runCall(call: ToolCall, n: number): Promise<string> {
    const { name, arguments: json } = call.function
    const tool = tools.find((t) => t.name === name)
    if (!tool) {
      const names = tools.map((t) => t.name).join(', ')
      return `Not run: there is no tool named "${name}". The tools are: ${names}.`
    }
    if (n >= MAX_CALLS_PER_ROUND) {
      return `Not run: at most ${MAX_CALLS_PER_ROUND} calls in one round. Ask again for the ones you still need.`
    }
    const args = parseArgs(json)
    if (!args) {
      console.warn(`Tool ${name} not run: arguments not a JSON object:`, json)
      return 'Not run: the arguments were not a JSON object.'
    }

    let label = name
    const i = activity.length
    const set = (state: Activity['state']) => {
      activity[i] = { id: call.id, kind: 'tool', label, state }
      show('looking-up', textBefore)
    }
    try {
      label = tool.label(args)
      set('running')
      // No timeout: a tool may wait for the user to approve a change.
      const result = await untilAborted(tool.run(args, signal), signal)
      set('done')
      lookups.push({ name, label, args, ok: true })
      return result
    } catch (err) {
      set('failed')
      lookups.push({ name, label, args, ok: false })
      // A refusal of the model's arguments lands here too: logged with the
      // arguments, so a developer can see what the model sent.
      if (!signal?.aborted) console.warn(`Tool ${name} failed:`, args, err)
      return `The tool failed: ${reason(err)}`
    }
  }
}
