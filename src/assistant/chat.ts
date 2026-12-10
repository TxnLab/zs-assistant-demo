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
  /** Once finished. */
  result: null | {
    /** Citations renumbered for display, one number per source. */
    text: string
    sources: Source[]
    activity: readonly Activity[]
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
  busy: boolean
}

export interface Chat {
  /** The same object until something changes. */
  get(): ChatState
  subscribe(listener: () => void): () => void
  /** Ignored while an answer is running, or for a blank question. */
  send(question: string): void
  /** Ends the running answer, which finishes with what had arrived. */
  stop(): void
  /** Stops, then empties the conversation. */
  clear(): void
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
  controller: AbortController
  turnId: string
}

interface Exchange {
  question: ChatMessage
  answer: ChatMessage
}

export function createChat(deps: ChatDeps): Chat {
  const ask = deps.ask ?? askWithTools
  const listeners = new Set<() => void>()
  let state: ChatState = { turns: [], busy: false }
  let history: Exchange[] = []
  let counter = 0
  // The answer under way. A callback from any other (one that `clear` ended)
  // must not write into the conversation that replaced it.
  let current: Running | null = null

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
      busy: false,
      turns: state.turns.map((t) =>
        t.id === id ? { ...t, running: false, progress: null, result } : t,
      ),
    })
  }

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
        onProgress: (progress) => {
          if (current === me) updateTurn(me.turnId, { progress })
        },
      })
    } catch (err) {
      // `ask` does not throw, but a turn left running would lock the box.
      if (current !== me) return
      finish(me.turnId, {
        text: '',
        sources: [],
        activity: [],
        costMicroUsdc: 0,
        tokens: null,
        ended: 'failed',
        truncated: false,
        empty: false,
        problem: errorLine(err),
      })
      return
    }

    // The payment goes out whether or not anyone is still watching.
    void answer.settled.then(() => deps.onSettled?.())
    if (current !== me) return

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
      const me = { controller: new AbortController(), turnId: turn.id }
      current = me
      setState({ turns: [...state.turns, turn], busy: true })
      void run(text, me)
    },
    stop() {
      current?.controller.abort()
    },
    clear() {
      current?.controller.abort()
      current = null
      history = []
      setState({ turns: [], busy: false })
    },
  }
}
