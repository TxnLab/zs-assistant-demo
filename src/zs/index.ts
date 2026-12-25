/**
 * The ZeroSignal side of the assistant: connect, pick a model, and ask, with
 * the app's tools, paying for each turn from the grant.
 */
export { readBalance, waitForGrant } from './balance'
export {
  type Citation,
  type Source,
  linkCitations,
  numberSources,
  parseCitation,
  siteOf,
  withoutCitations,
} from './citations'
export {
  type ConnectOptions,
  type ConnectResult,
  GrantInUseError,
  MAX_TICKET_MICRO_USDC,
  NETWORK,
  openConnect,
  startClient,
  stopClient,
  ticketSpendGuard,
  toAppGrant,
} from './client'
export { errorLine } from './errors'
export {
  type AppGrant,
  forgetGrant,
  grantNumber,
  loadGrant,
  saveGrant,
} from './grant'
export { localStorageJournal } from './journal'
export {
  type AssistantModel,
  FAIR_PRICE_FACTOR,
  MAX_OUTPUT_TOKENS,
  MIN_CONTEXT_WINDOW,
  PICKER_SIZE,
  PREFERENCE,
  REASONING_MAX_OUTPUT_TOKENS,
  admitsNode,
  assistantModels,
  loadModels,
  maxOutputFor,
} from './models'
export {
  SETTLE_WAIT_MS,
  SLOTS_FULL_RETRIES,
  type Slot,
  type SlotCount,
  type SlotsChain,
  SlotsHeldError,
  type SlotsReading,
  TicketSlots,
  isSlotsFull,
  readSlots,
  slotsFor,
} from './slots'
export {
  type Ending,
  type Lookup,
  MAX_CALLS_PER_ROUND,
  MAX_ROUNDS,
  type Progress,
  type ToolAnswer,
  type ToolLoopOptions,
  askWithTools,
} from './tool-loop'
export { ask, historyEntry, responsesInput } from './turn'
export type {
  Activity,
  Answer,
  AskOptions,
  Charge,
  ChatMessage,
  Status,
  Tokens,
  Tool,
  ToolCall,
  TurnProgress,
} from './types'
