/**
 * One paid answer: the conversation goes sealed to a node, which is paid from
 * the app account and streams the answer back.
 */
import {
  type Client,
  type Event,
  type Request,
  type Stream,
  isZsError,
} from '@txnlab/zerosignal'

import {
  type Citation,
  linkCitations,
  parseCitation,
  withoutCitations,
} from './citations'
import { type AssistantModel, admitsNode, maxOutputFor } from './models'
import {
  POOL_RETRIES,
  delay,
  isPoolFull,
  poolRetryWait,
  slotsFor,
} from './slots'

/**
 * A function the model may call. The browser runs it, and the model reads
 * its result in the next turn, which is another paid answer.
 */
export interface Tool {
  name: string
  description: string
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>
  /** What the chat shows while it runs: "transactions matching “coffee”". */
  label(args: Record<string, unknown>): string
  /**
   * The result for the model, as text. A throw is told to the model as a
   * failure. A tool that changes the app's data asks the user first, inside
   * `run`: nothing times it out, and `signal` aborts it.
   */
  run(args: Record<string, unknown>, signal?: AbortSignal): Promise<string>
}

/** A function call the model asked for, in chat completions' spelling. */
export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/** The conversation, in chat completions' spelling. */
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

/** Where a turn is, for a status line. */
export type Status =
  /** Waiting for an earlier answer's payment to settle: the slots are full. */
  | 'settling'
  | 'finding-node'
  /** Paid; waiting for the model's first word. */
  | 'waiting'
  | 'thinking'
  | 'answering'
  /** Running the app's own tools, between turns. */
  | 'looking-up'

/** One lookup in an answer: one of the app's tools, or the node's web tools. */
export interface Activity {
  id: string
  kind: 'tool' | 'web'
  label: string
  state: 'running' | 'done' | 'failed'
  /** The page read, for a web read that finished. */
  url?: string
}

export interface TurnProgress {
  status: Status
  /** The text so far, citations linked. */
  text: string
  web: readonly Activity[]
}

export interface Tokens {
  input: number
  /** Includes `reasoning`. */
  output: number
  reasoning: number
}

export interface Answer {
  /** The answer, its `[N]` web citations linked to their sources. */
  text: string
  /** The web sources the node gave the model, in the order they came. */
  citations: Citation[]
  reasoning: string
  /** Function calls the model asked for, instead of or after its text. */
  toolCalls: ToolCall[]
  web: Activity[]
  /**
   * What the turn cost in microUSDC: the node's charge plus the protocol fee.
   * 0 when nothing was paid; null when it paid and the amount isn't known
   * (no receipt, a receipt that failed its check, or the fee rate unread).
   */
  cost: number | null
  /** From the node's receipt; null without one. */
  tokens: Tokens | null
  /** The model stopped at its output limit. */
  truncated: boolean
  /** The model gave no text and called nothing. */
  empty: boolean
  /** The node's receipt failed its check; the SDK protested it. */
  violated: boolean
  /** Why the turn failed, or null. What arrived before it is kept. */
  error: unknown
  /**
   * Resolves once the turn's payment is sent (at once if it never paid).
   * Never rejects. The balance is worth reading again after it.
   */
  settled: Promise<void>
}

export interface AskOptions {
  model: AssistantModel
  messages: readonly ChatMessage[]
  tools?: readonly Tool[]
  /**
   * Lets the model search and read the web, through tools the node runs.
   * Off by default: each search's results count against what a turn sets
   * aside, so it reserves much more.
   */
  web?: boolean
  /** 'none': the model must answer now. Tools are still described, since the conversation calls them. */
  toolChoice?: 'auto' | 'none'
  signal?: AbortSignal
  /** Called with a new object each time something changes. */
  onProgress?: (progress: TurnProgress) => void
}

// The node's own tools. Only the type is sent: the node supplies the rest.
const WEB_TOOLS = [{ type: 'zs_web_search' }, { type: 'zs_web_read' }]

type ResponsesItem =
  | { role: 'system' | 'user'; content: string }
  | {
      type: 'message'
      role: 'assistant'
      id: string
      status: 'completed'
      content: { type: 'output_text'; text: string; annotations: [] }[]
    }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string }

/**
 * The conversation as `/v1/responses` input. An earlier answer goes as the
 * model's own output message, since strict backends refuse it as a bare
 * string, and its calls and their results as function_call items.
 */
export function responsesInput(
  messages: readonly ChatMessage[],
): ResponsesItem[] {
  return messages.flatMap((m, n): ResponsesItem[] => {
    if (m.role === 'tool') {
      return [
        {
          type: 'function_call_output',
          call_id: m.tool_call_id,
          output: m.content,
        },
      ]
    }
    if (m.role !== 'assistant') return [{ role: m.role, content: m.content }]
    const items: ResponsesItem[] = []
    if (m.content) {
      items.push({
        type: 'message',
        role: 'assistant',
        id: `msg_${n}`,
        status: 'completed',
        content: [{ type: 'output_text', text: m.content, annotations: [] }],
      })
    }
    for (const c of m.tool_calls ?? []) {
      items.push({
        type: 'function_call',
        call_id: c.id,
        name: c.function.name,
        arguments: c.function.arguments,
      })
    }
    return items
  })
}

/** A node's news of its web tools, in words. */
export function webActivityLabel(
  name: string,
  done: boolean,
  action: unknown,
): { label: string; url?: string } {
  const a = (action && typeof action === 'object' ? action : {}) as {
    query?: unknown
    url?: unknown
  }
  const query =
    typeof a.query === 'string' ? a.query.replace(/\s+/g, ' ').trim() : ''
  if (name === 'zs_web_search') {
    const what = query ? `the web for “${query.slice(0, 80)}”` : 'the web'
    return { label: `${done ? 'Searched' : 'Searching'} ${what}` }
  }
  if (name === 'zs_web_read') {
    if (!done) return { label: 'Reading a page' }
    // Only an http(s) page is linked: the chat renders it.
    const url = parseCitation({ url: a.url })?.url
    return url
      ? { label: `Read ${new URL(url).host}`, url }
      : { label: 'Could not read a page' }
  }
  return { label: done ? `Ran ${name}` : `Running ${name}` }
}

/**
 * One answer from `model`. Each turn first takes one of the account's ticket
 * slots (`slots.ts`), and a turn that still finds them all held is sent
 * again, up to POOL_RETRIES times. Never throws for a turn that failed: the
 * error comes back with whatever had arrived.
 */
export async function ask(client: Client, opts: AskOptions): Promise<Answer> {
  const slots = slotsFor(client)
  for (let attempt = 0; ; attempt++) {
    let slot
    try {
      slot = await slots.take(opts.signal, () =>
        opts.onProgress?.({ status: 'settling', text: '', web: [] }),
      )
    } catch (err) {
      return failed(err)
    }
    const answer = await askOnce(client, opts)
    slot.release(answer.settled)
    if (!isPoolFull(answer.error) || attempt >= POOL_RETRIES) return answer
    try {
      await delay(poolRetryWait(answer.error), opts.signal)
    } catch {
      return answer
    }
  }
}

function failed(error: unknown): Answer {
  return {
    text: '',
    citations: [],
    reasoning: '',
    toolCalls: [],
    web: [],
    cost: 0,
    tokens: null,
    truncated: false,
    empty: false,
    violated: false,
    error,
    settled: Promise.resolve(),
  }
}

/** The node's charge plus the protocol fee, which the escrow rounds down. */
function costOf(ev: Extract<Event, { type: 'receipt.verified' }>) {
  if (!ev.feeBpsKnown) return null
  const charged = ev.receipt.amount_charged
  return charged + Math.floor((charged * ev.feeBps) / 10_000)
}

async function askOnce(client: Client, opts: AskOptions): Promise<Answer> {
  const { model, tools = [], web = false, toolChoice = 'auto' } = opts
  const allTools = [
    ...tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    })),
    ...(web ? WEB_TOOLS : []),
  ]
  const request: Request = {
    endpoint: '/v1/responses',
    body: JSON.stringify({
      model: model.id,
      input: responsesInput(opts.messages),
      stream: true,
      max_output_tokens: maxOutputFor(model),
      ...(allTools.length > 0 && { tools: allTools, tool_choice: toolChoice }),
    }),
    admitNode: (op) => admitsNode(op, model, web),
  }

  let status: Status = 'finding-node'
  let text = ''
  // The output item the last text came in: an answer can come in several,
  // around web lookups.
  let textItem = ''
  let reasoning = ''
  // The turn's annotations in the order they came, which is how the model
  // numbers them; one that isn't a usable link keeps its place as null.
  const numbered: (Citation | null)[] = []
  // A call's arguments arrive in pieces, each naming its call.
  const calls = new Map<string, ToolCall>()
  let webActivity: Activity[] = []
  let paid = false
  let cost: number | null = 0
  let tokens: Tokens | null = null
  let reasoningTokens = 0
  let truncated = false
  let doneEmpty = false
  let violated = false
  let error: unknown = null

  const report = () =>
    opts.onProgress?.({
      status,
      text: linkCitations(text, numbered),
      web: webActivity,
    })

  let turn: Stream | undefined
  try {
    // Builds the turn and sends nothing: it runs as its events are read.
    turn = client.stream(request, opts.signal)
    report()
    for await (const ev of turn.events()) {
      switch (ev.type) {
        case 'payment.committed':
          paid = true
          status = 'waiting'
          report()
          break
        case 'delta.reasoning':
          reasoning += ev.delta
          if (status !== 'thinking') {
            status = 'thinking'
            report()
          }
          break
        case 'delta.text':
          if (text && ev.itemId !== textItem && !text.endsWith('\n\n')) {
            text += '\n\n'
          }
          textItem = ev.itemId
          text += ev.delta
          status = 'answering'
          report()
          break
        case 'annotation.added':
          numbered.push(parseCitation(ev.annotation))
          break
        case 'delta.tool_call': {
          const key = ev.callId || ev.itemId
          const call = calls.get(key) ?? {
            id: ev.callId,
            type: 'function' as const,
            function: { name: ev.name, arguments: '' },
          }
          call.id ||= ev.callId
          call.function.name ||= ev.name
          call.function.arguments += ev.argumentsDelta
          calls.set(key, call)
          break
        }
        case 'tool.status': {
          const id = ev.callId || ev.itemId
          const done = ev.state === 'completed'
          const activity: Activity = {
            id,
            kind: 'web',
            state: done ? 'done' : 'running',
            ...webActivityLabel(ev.name, done, ev.action),
          }
          const i = webActivity.findIndex((a) => a.id === id)
          webActivity =
            i === -1
              ? [...webActivity, activity]
              : webActivity.map((a, n) => (n === i ? activity : a))
          report()
          break
        }
        case 'usage':
          reasoningTokens = ev.reasoningTokens
          break
        case 'receipt.verified':
          cost = costOf(ev)
          tokens = {
            input: ev.receipt.actual_input_count,
            output: ev.receipt.actual_output_count,
            reasoning: reasoningTokens,
          }
          break
        case 'receipt.violated':
          violated = true
          break
        case 'done':
          truncated =
            ev.finishReason === 'length' ||
            ev.incompleteReason === 'max_output_tokens'
          doneEmpty = ev.empty
          break
      }
    }
  } catch (err) {
    error = turn?.err ?? err
    if (!opts.signal?.aborted) console.warn('ZeroSignal turn failed:', error)
  }
  // Paid with no verified receipt: what it cost is the escrow's to settle.
  if (tokens === null && (paid || (isZsError(error) && error.paid))) cost = null
  const toolCalls = [...calls.values()].filter((c) => c.id && c.function.name)
  return {
    text: linkCitations(text, numbered),
    citations: numbered.filter((c): c is Citation => c !== null),
    reasoning,
    toolCalls,
    web: webActivity,
    cost,
    tokens,
    truncated,
    empty: !error && toolCalls.length === 0 && (doneEmpty || !text.trim()),
    violated,
    error,
    // wait() rejects for a turn whose events were never read.
    settled: (turn?.wait() ?? Promise.resolve()).then(
      () => {},
      () => {},
    ),
  }
}

/**
 * A finished answer as the conversation keeps it for the next question: its
 * text alone, citation links out. The tool calls and results are left out,
 * since they are the bulk of what a turn sends and the model can look again.
 * Null for an answer with no text.
 */
export function historyEntry(answer: { text: string }): ChatMessage | null {
  const content = withoutCitations(answer.text).trim()
  return content ? { role: 'assistant', content } : null
}
