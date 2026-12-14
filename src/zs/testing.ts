/**
 * Test-only: a fake Client whose turns play scripted events, so the turn and
 * the tool loop can be tested without a network. Nothing else imports it.
 */
import {
  type Client,
  type Event,
  type Request,
  ZsError,
} from '@txnlab/zerosignal'

import type { AssistantModel } from './models'
import { type SlotsChain, slotsFor } from './slots'

export interface Script {
  events?: Event[]
  /** The turn's error, thrown after its events. */
  error?: unknown
  /** What the turn's wait() waits on; resolved at once when absent. */
  settle?: Promise<unknown>
  /** Holds the stream before event `at` until `until` resolves. */
  hold?: { at: number; until: Promise<unknown> }
}

export interface Sent {
  request: Request
  // The JSON body, as the node would read it.
  body: {
    model: string
    input: unknown[]
    max_output_tokens: number
    tools?: { type: string; name?: string }[]
    tool_choice?: string
  }
}

/**
 * A chain whose account never has a ticket open but this page's, and whose
 * pool backs more slots than any Client here has.
 */
export const emptyChain = (): SlotsChain => ({
  readPool: async () => ({ open: 0, backed: 1_000 }),
  freeAt: async () => null,
})

/**
 * A Client playing `scripts` in order, its slot gate reading `chain`.
 * `signals` holds the signal each turn's stream was given.
 */
export function fakeClient(
  scripts: Script[],
  slots = 2,
  chain: SlotsChain = emptyChain(),
) {
  const sent: Sent[] = []
  const signals: (AbortSignal | undefined)[] = []
  const client = {
    config: { concurrentSlots: slots },
    stream(request: Request, signal?: AbortSignal) {
      const script = scripts.shift()
      if (!script) throw new Error('no turn scripted')
      sent.push({ request, body: JSON.parse(request.body as string) })
      signals.push(signal)
      return fakeStream(script, signal)
    },
  } as unknown as Client
  slotsFor(client, chain)
  return { client, sent, signals }
}

function fakeStream(script: Script, signal?: AbortSignal) {
  let started = false
  let paid = false
  let err: unknown
  return {
    get err() {
      return err
    },
    async *events() {
      started = true
      try {
        const events = script.events ?? []
        for (let i = 0; i <= events.length; i++) {
          if (script.hold?.at === i) await script.hold.until
          await Promise.resolve()
          if (signal?.aborted) {
            // As the SDK: cancelled before payment, interrupted after.
            throw paid
              ? new ZsError({
                  kind: 'interrupted',
                  code: 'stream_interrupted',
                  message: 'aborted',
                  paid: true,
                })
              : new ZsError({
                  kind: 'interrupted',
                  code: 'canceled',
                  message: 'aborted',
                })
          }
          if (i < events.length) {
            paid ||= events[i].type === 'payment.committed'
            yield events[i]
          }
        }
        if (script.error) throw script.error
      } catch (e) {
        err = e
        throw e
      }
    },
    wait() {
      if (!started) return Promise.reject(new Error('wait before events'))
      return script.settle ?? Promise.resolve({ settlement: {} })
    },
  }
}

export function deferred<T = void>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

// Event builders. The SDK's events carry more than a turn reads; the casts
// leave the rest out.
const ev = (e: object) => e as Event

export const reserved = (expiresAt: Date) =>
  ev({ type: 'reserve.succeeded', ticketId: 't', maxPrice: 1000, expiresAt })
export const committed = () =>
  ev({ type: 'payment.committed', ticketId: 't', openTxId: 'x' })
export const text = (delta: string, itemId = 'msg1') =>
  ev({ type: 'delta.text', itemId, delta })
export const reasoning = (delta: string) =>
  ev({ type: 'delta.reasoning', itemId: 'r1', delta })
export const call = (callId: string, name: string, argumentsDelta: string) =>
  ev({
    type: 'delta.tool_call',
    itemId: `fc_${callId}`,
    callId,
    name,
    argumentsDelta,
  })
export const cite = (url: string, title = '') =>
  ev({
    type: 'annotation.added',
    itemId: 'msg1',
    annotation: { type: 'url_citation', url, title },
  })
export const webStatus = (
  callId: string,
  name: string,
  state: 'in_progress' | 'completed',
  action: unknown,
) =>
  ev({
    type: 'tool.status',
    itemId: callId,
    callId,
    name,
    state,
    action,
    icons: {},
  })
export const receipt = (
  charged: number,
  { feeBps = 0, feeBpsKnown = true, input = 100, output = 10 } = {},
) =>
  ev({
    type: 'receipt.verified',
    receipt: {
      amount_charged: charged,
      actual_input_count: input,
      actual_output_count: output,
    },
    feeBps,
    feeBpsKnown,
  })
export const usage = (reasoningTokens: number) =>
  ev({
    type: 'usage',
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens,
    source: 'response',
  })
export const settleSent = () =>
  ev({ type: 'settle.submitted', ticketId: 't', txId: 's', atomic: true })
export const done = (finishReason = 'stop', incompleteReason = '') =>
  ev({ type: 'done', finishReason, incompleteReason, empty: false })

/** A paid turn that answers `answer`, charged `charged` microUSDC. */
export const paidAnswer = (answer: string, charged = 1000): Script => ({
  events: [committed(), text(answer), receipt(charged), done()],
})

/** A paid turn that calls tools: [callId, name, json] each. */
export const paidCalls = (
  calls: [string, string, string][],
  charged = 1000,
): Script => ({
  events: [
    committed(),
    ...calls.map(([id, name, json]) => call(id, name, json)),
    receipt(charged),
    done(),
  ],
})

export const poolFull = (retryAfter = 2000) =>
  new ZsError({
    kind: 'busy',
    code: 'mbr_pool_exhausted',
    message: 'all slots in use',
    retryAfter,
    paid: true,
  })

export const MODEL: AssistantModel = {
  id: 'test-model',
  members: ['test-model'],
  inputUsdPer1m: 1,
  outputUsdPer1m: 2,
  contextWindow: 128_000,
  maxOutputTokens: 0,
  reasoning: false,
}
