/**
 * The shapes a turn takes and gives back: the conversation, the app's tools,
 * and the answer.
 */
import type { Citation } from './citations'
import type { AssistantModel } from './models'

/**
 * A function the model may call. The browser runs it, and the model reads
 * its result in the next turn, which is another paid answer.
 */
export interface Tool {
  name: string
  description: string
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>
  /** What the chat shows while it runs: "Transactions matching “coffee”". */
  label(args: Record<string, unknown>): string
  /**
   * The result for the model, as text. A throw is told to the model as a
   * failure, with its message, and logged: throw to refuse arguments the
   * model got wrong. A tool that changes the app's data asks the user first,
   * inside `run`: nothing times it out, and `signal` aborts it.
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
  /**
   * Waiting for an earlier answer's payment to be settled or returned: the
   * slots are full.
   */
  | 'settling'
  | 'finding-node'
  /** Paid; waiting for the model's first word. */
  | 'waiting'
  | 'thinking'
  | 'answering'
  /** Running the app's own tools, between turns. */
  | 'looking-up'

/** One lookup in an answer: one of the app's tools, or the node's web search. */
export interface Activity {
  id: string
  kind: 'tool' | 'web'
  label: string
  state: 'running' | 'done' | 'failed'
  /** A page to link beside the lookup, when it has one. */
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

/** What a turn cost, once its payment is sent. */
export interface Charge {
  /** As `Answer.cost`. */
  cost: number | null
  /** As `Answer.tokens`. */
  tokens: Tokens | null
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
   * Resolves once the turn's payment is sent (at once if it never paid),
   * with what it cost. For an answer stopped after it paid, that is once the
   * stream has been read to its end in the background, and the cost is the
   * receipt's, where `cost` above is still null. Never rejects. The balance
   * is worth reading again after it.
   */
  settled: Promise<Charge>
}

export interface AskOptions {
  model: AssistantModel
  messages: readonly ChatMessage[]
  tools?: readonly Tool[]
  /**
   * Lets the model search the web, through a tool the node runs. Off by
   * default: each search's results count against what a turn sets aside, so
   * it reserves much more.
   */
  web?: boolean
  /** 'none': the model must answer now. Tools are still described, since the conversation calls them. */
  toolChoice?: 'auto' | 'none'
  /**
   * Stop: ends the answer at once, with what had arrived. A turn not yet paid
   * is cancelled; a paid one is read to its end in the background, so its
   * receipt is checked and its ticket settled (`turn.ts`). No further round
   * or tool starts, and a running tool is aborted.
   */
  signal?: AbortSignal
  /**
   * Cuts the stream itself, paid or not. For teardown only: a paid turn cut
   * before its receipt is read holds one of the account's slots until its
   * ticket lapses, which can be an hour (`slots.ts`).
   */
  cut?: AbortSignal
  /** Called with a new object each time something changes, until it ends. */
  onProgress?: (progress: TurnProgress) => void
}
