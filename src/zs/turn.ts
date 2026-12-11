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
import { admitsNode, maxOutputFor } from './models'
import {
  POOL_RETRIES,
  type Slot,
  delay,
  isPoolFull,
  poolRetryWait,
  slotsFor,
} from './slots'
import type {
  Activity,
  Answer,
  AskOptions,
  Charge,
  ChatMessage,
  Status,
  Tokens,
  ToolCall,
} from './types'

/**
 * The node's own tools. Only the type is sent: the node supplies the rest.
 *
 * Search only, no page reads (`zs_web_read`). Text the model reads, in
 * statements and in search results, can tell it to read a page whose address
 * carries the user's data (`https://evil.example/?d=<their totals>`), and the
 * node would fetch that page before the app ever saw the address.
 */
const WEB_TOOLS = [{ type: 'zs_web_search' }]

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

/** A node's news of a tool it runs, such as web search, in words. */
export function webActivityLabel(
  name: string,
  done: boolean,
  action: unknown,
): { label: string } {
  if (name === 'zs_web_search') {
    const query = (action as { query?: unknown } | null)?.query
    const words =
      typeof query === 'string' ? query.replace(/\s+/g, ' ').trim() : ''
    const what = words ? `the web for “${words.slice(0, 80)}”` : 'the web'
    return { label: `${done ? 'Searched' : 'Searching'} ${what}` }
  }
  return { label: done ? `Ran ${name}` : `Running ${name}` }
}

/** An answer with nothing in it yet. */
function answerOf(parts: Partial<Answer>): Answer {
  const charge: Charge = { cost: parts.cost ?? 0, tokens: parts.tokens ?? null }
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
    error: null,
    settled: Promise.resolve(charge),
    ...parts,
  }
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
      return answerOf({ error: err })
    }
    let answer: Answer
    let readEnd: Promise<void> | undefined
    try {
      ;({ answer, readEnd } = await askOnce(client, opts, slot))
    } catch (err) {
      // Only building the request can throw, before anything is sent. The
      // slot must go back all the same.
      answer = answerOf({ error: err })
    }
    slot.release(answer.settled, readEnd)
    // The one error sent again, and the one paid error that is. The gate
    // read the chain before this turn, but that read can be a round behind
    // the pool. A pool-full refusal of an open the node submitted comes back
    // with `paid: true`, since the SDK can't see whether the open landed; the
    // refusal is the node's word that it did not. The SDK still watches that
    // ticket and refunds it if it did. The retries are bounded by
    // POOL_RETRIES, and each ticket by the spend cap. Any other error, paid
    // or not, ends the answer here: once a turn may have paid, sending it
    // again could pay twice.
    if (!isPoolFull(answer.error) || attempt >= POOL_RETRIES) return answer
    try {
      await delay(poolRetryWait(answer.error), opts.signal)
    } catch {
      return answer
    }
  }
}

/** The node's charge plus the protocol fee, which the escrow rounds down. */
function costOf(ev: Extract<Event, { type: 'receipt.verified' }>) {
  if (!ev.feeBpsKnown) return null
  const charged = ev.receipt.amount_charged
  return charged + Math.floor((charged * ev.feeBps) / 10_000)
}

/** One turn, and the end of its stream's read, which can outlast the answer. */
async function askOnce(
  client: Client,
  opts: AskOptions,
  slot: Slot,
): Promise<{ answer: Answer; readEnd: Promise<void> }> {
  const { model, tools = [], web = false, toolChoice = 'auto' } = opts
  const { signal: stop, cut } = opts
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
  // A call's arguments arrive in pieces. A piece can come with an empty call
  // id and name (the SDK has them only once the node announced the call), so
  // the pieces are keyed by the output item when there is no call id, and
  // the id and name filled in from whichever piece has them.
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
  // The answer on screen has ended (Stop): the stream may still be read.
  let ended = false

  const report = () => {
    if (ended) return
    // The listener is the UI's. Its failure must not stop the turn being
    // read, or its receipt would go unread and its ticket unsettled.
    try {
      opts.onProgress?.({
        status,
        text: linkCitations(text, numbered),
        web: webActivity,
      })
    } catch (err) {
      console.error('onProgress threw:', err)
    }
  }

  // The stream's own signal. `cut` aborts it; Stop does only before payment.
  const stream = new AbortController()
  const onCut = () => stream.abort(cut?.reason)
  let onStop = () => {}
  const stopped = new Promise<void>((resolve) => {
    onStop = () => {
      // Here Stop and the stream part ways. A turn the SDK has not reported
      // paid is cancelled. A paid one is read to its end in the
      // background. Cancelled, it would end without a verified receipt, so
      // the page could not settle it: the node would post its claim alone,
      // and the ticket would hold one of the account's slots until it
      // lapses, which can be an hour (`slots.ts`). Read to its end, it costs
      // the rest of its answer, bounded by the turn's output limit (usually a
      // fraction of a cent, never more than the ticket set aside), and
      // settles in seconds.
      if (!paid) stream.abort(stop?.reason)
      resolve()
    }
  })
  if (cut?.aborted) onCut()
  cut?.addEventListener('abort', onCut, { once: true })
  if (stop?.aborted) onStop()
  stop?.addEventListener('abort', onStop, { once: true })

  let turn: Stream | undefined
  const read = (async () => {
    try {
      // Builds the turn and sends nothing: it runs as its events are read.
      turn = client.stream(request, stream.signal)
      report()
      for await (const ev of turn.events()) {
        switch (ev.type) {
          case 'payment.committed':
            // An empty openTxId is a free turn that opened nothing.
            if (ev.openTxId !== '') {
              paid = true
              slot.paid(ev.ticketId)
            }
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
      if (!stream.signal.aborted) console.warn('ZeroSignal turn failed:', error)
    } finally {
      stop?.removeEventListener('abort', onStop)
      cut?.removeEventListener('abort', onCut)
    }
    paid ||= isZsError(error) && error.paid
  })()

  // Paid with no verified receipt: what it cost is the escrow's to settle.
  // A pool-full refusal comes with `paid: true`, since the SDK can't see
  // whether the open landed, but the refusal is the node's word that it did
  // not: nothing was charged (and the SDK refunds the ticket if it did).
  const charge = (): Charge => ({
    cost: paid && tokens === null && !isPoolFull(error) ? null : cost,
    tokens,
  })
  const settled = read
    // wait() rejects for a turn whose events were never read.
    .then(() => turn?.wait())
    .then(
      () => {},
      () => {},
    )
    .then(charge)

  const byStop = await Promise.race([
    read.then(() => false),
    stopped.then(() => true),
  ])
  if (byStop) {
    ended = true
    const answer = answerOf({
      text: linkCitations(text, numbered),
      citations: numbered.filter((c): c is Citation => c !== null),
      reasoning,
      web: webActivity,
      // Known once the stream is read to its end: `settled` says.
      cost: paid ? null : 0,
      violated,
      error: stop?.reason,
      settled,
    })
    return { answer, readEnd: read }
  }

  const toolCalls = [...calls.values()].filter((c) => c.id && c.function.name)
  const answer = answerOf({
    text: linkCitations(text, numbered),
    citations: numbered.filter((c): c is Citation => c !== null),
    reasoning,
    toolCalls,
    web: webActivity,
    ...charge(),
    truncated,
    empty: !error && toolCalls.length === 0 && (doneEmpty || !text.trim()),
    violated,
    error,
    settled,
  })
  return { answer, readEnd: read }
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
