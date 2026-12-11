/**
 * The conversation the UI renders. It owns the list of turns and the history
 * sent with each new question, and calls the answer machinery (`askWithTools`
 * from `src/zs`) once per question. It knows nothing of React: `get` and
 * `subscribe` are what `useSyncExternalStore` wants, and every change makes a
 * new state object, and new turn objects for the turns that changed, because
 * React compares by identity.
 */
import type { Client } from '@txnlab/zerosignal'

import {
  type Activity,
  type AssistantModel,
  type ChatMessage,
  type Ending,
  type Progress,
  type Source,
  type Tokens,
  type Tool,
  type ToolAnswer,
  askWithTools,
  errorLine,
  historyEntry,
  numberSources,
} from '../zs'
import { systemMessage } from './system-prompt'

export interface ChatTurn {
  id: string
  question: string
  running: boolean
  /** While running: status, text so far, lookups so far. */
  progress: Progress | null
  /**
   * Once finished. Replaced by a new object if the cost comes in later: an
   * answer stopped after it paid is read to its end in the background.
   */
  result: null | {
    /** Citations renumbered for display, one number per source. */
    text: string
    sources: Source[]
    activity: readonly Activity[]
    /** Null while unknown, as a stopped answer's is until it is paid for. */
    costMicroUsdc: number | null
    tokens: Tokens | null
    ended: Ending
    truncated: boolean
    empty: boolean
    /** One line for the user when the answer failed or was stopped, else null. */
    problem: string | null
  }
}

export interface ChatState {
  turns: readonly ChatTurn[]
  /** An answer is running. False as soon as it is stopped. */
  busy: boolean
  /**
   * A turn this chat sent is still being read, or its payment is not sent
   * yet: a stopped answer finishing in the background included.
   */
  paying: boolean
}

export interface Chat {
  /** The same object until something changes. */
  get(): ChatState
  subscribe(listener: () => void): () => void
  /** Ignored while an answer is running, or for a blank question. */
  send(question: string): void
  /**
   * Ends the running answer at once, with what had arrived. A turn it had
   * paid for is read to its end in the background and paid for (`paying`),
   * and the answer's cost filled in then.
   */
  stop(): void
  /** Stops, then empties the conversation. */
  clear(): void
  /**
   * Resolves once nothing this chat sent is being read or paid for, the
   * stopped and cleared answers included. Await it, as long as you can
   * afford, before `stopClient`. Never rejects.
   */
  idle(): Promise<void>
  /**
   * Teardown only: stops, and cuts every stream still being read. A paid
   * turn cut before its receipt is read holds one of the account's slots
   * until its ticket lapses, which can be an hour.
   */
  abort(): void
}

export interface ChatDeps {
  client: Client
  /** Read when a question is sent, so a change applies to the next one. */
  model: () => AssistantModel
  web: () => boolean
  tools: readonly Tool[]
  /** Called for every question: the app's data as of now. */
  context: () => string
  /** Called once an answer's payments are sent: the balance is worth re-reading. */
  onSettled?: () => void
  /** Replaced in tests. */
  ask?: typeof askWithTools
}

/**
 * Earlier questions sent along with a new one. Every question re-sends them
 * and the user pays for them every time, so a long conversation would cost
 * more with each message. Older ones are dropped; the model can look the data
 * up again.
 */
export const MAX_HISTORY_EXCHANGES = 8

const NO_ANSWER = 'The model gave no answer. Try asking another way.'
const ROUND_LIMIT =
  'It looked things up for as long as it is allowed to, then answered with what it had found.'
const CUT_OFF = 'The answer ran past the model’s length limit and was cut off.'

/** The one line that tells the user why an answer is not the whole story. */
function problemOf(answer: ToolAnswer): string | null {
  const stopped = answer.ended === 'stopped'
  if (stopped || answer.error) return errorLine(answer.error, { stopped })
  if (answer.empty) return NO_ANSWER
  if (answer.ended === 'round-limit') return ROUND_LIMIT
  if (answer.truncated) return CUT_OFF
  return null
}

interface Running {
  /** Stop: ends the answer. */
  controller: AbortController
  /** Teardown: cuts its streams. */
  cut: AbortController
  turnId: string
}

interface Exchange {
  question: ChatMessage
  answer: ChatMessage
}

export function createChat(deps: ChatDeps): Chat {
  const ask = deps.ask ?? askWithTools
  const listeners = new Set<() => void>()
  let state: ChatState = { turns: [], busy: false, paying: false }
  let history: Exchange[] = []
  let counter = 0
  // The answer under way. A callback from any other (one that `clear` ended)
  // must not write into the conversation that replaced it.
  let current: Running | null = null
  // Every answer not yet idle: still running, or its payments not yet sent.
  const working = new Set<Promise<void>>()
  const runs = new Set<Running>()

  function setState(next: ChatState): void {
    state = next
    for (const listener of [...listeners]) listener()
  }

  function updateTurn(id: string, change: Partial<ChatTurn>): void {
    setState({
      ...state,
      turns: state.turns.map((t) => (t.id === id ? { ...t, ...change } : t)),
    })
  }

  function finish(id: string, result: NonNullable<ChatTurn['result']>): void {
    current = null
    setState({
      ...state,
      busy: false,
      turns: state.turns.map((t) =>
        t.id === id ? { ...t, running: false, progress: null, result } : t,
      ),
    })
  }

  /** Resolves once the answer has ended and its payments are sent. */
  async function run(question: string, me: Running): Promise<void> {
    let answer: ToolAnswer
    try {
      const web = deps.web()
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: systemMessage(deps.context(), { web }),
        },
        ...history.flatMap((e) => [e.question, e.answer]),
        { role: 'user', content: question },
      ]
      answer = await ask(deps.client, {
        model: deps.model(),
        messages,
        tools: deps.tools,
        web,
        signal: me.controller.signal,
        cut: me.cut.signal,
        onProgress: (progress) => {
          if (current === me) updateTurn(me.turnId, { progress })
        },
      })
    } catch (err) {
      // `ask` does not throw, but a turn left running would lock the box.
      // Whether it paid is unknown, so the cost is too, and the balance is
      // worth reading again.
      if (current === me) {
        finish(me.turnId, {
          text: '',
          sources: [],
          activity: [],
          costMicroUsdc: null,
          tokens: null,
          ended: 'failed',
          truncated: false,
          empty: false,
          problem: errorLine(err),
        })
      }
      deps.onSettled?.()
      return
    }

    if (current === me) showAnswer(question, me, answer)
    // The payment goes out whether or not anyone is still watching. A turn
    // stopped after it paid is still being read: its cost comes in here.
    const { cost, tokens } = await answer.settled
    const shown = state.turns.find((t) => t.id === me.turnId)?.result
    if (
      shown &&
      (shown.costMicroUsdc !== cost ||
        JSON.stringify(shown.tokens) !== JSON.stringify(tokens))
    ) {
      updateTurn(me.turnId, {
        result: { ...shown, costMicroUsdc: cost, tokens },
      })
    }
    deps.onSettled?.()
  }

  function showAnswer(question: string, me: Running, answer: ToolAnswer) {
    const reply = historyEntry(answer)
    if (reply) {
      // A question with no answer text stays out: the next request would
      // otherwise carry two user messages in a row.
      const asked = { role: 'user', content: question } as const
      history = [...history, { question: asked, answer: reply }].slice(
        -MAX_HISTORY_EXCHANGES,
      )
    }
    const numbered = numberSources(answer.text, answer.citations)
    finish(me.turnId, {
      text: numbered.text,
      sources: numbered.sources,
      activity: answer.activity,
      costMicroUsdc: answer.cost,
      tokens: answer.tokens,
      ended: answer.ended,
      truncated: answer.truncated,
      empty: answer.empty,
      problem: problemOf(answer),
    })
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    send(question) {
      const text = question.trim()
      if (!text || state.busy) return
      const turn: ChatTurn = {
        id: `turn-${++counter}`,
        question: text,
        running: true,
        progress: { status: 'finding-node', text: '', activity: [] },
        result: null,
      }
      const me: Running = {
        controller: new AbortController(),
        cut: new AbortController(),
        turnId: turn.id,
      }
      current = me
      setState({ turns: [...state.turns, turn], busy: true, paying: true })
      const work = run(text, me).catch((err) => {
        console.error('The chat failed to finish an answer:', err)
      })
      working.add(work)
      runs.add(me)
      void work.then(() => {
        working.delete(work)
        runs.delete(me)
        if (working.size === 0) setState({ ...state, paying: false })
      })
    },
    stop() {
      current?.controller.abort()
    },
    clear() {
      current?.controller.abort()
      current = null
      history = []
      setState({ ...state, turns: [], busy: false })
    },
    async idle() {
      // An answer may start while this waits: it is waited for too.
      while (working.size > 0) await Promise.all(working)
    },
    abort() {
      for (const r of runs) {
        r.controller.abort()
        r.cut.abort()
      }
    },
  }
}
