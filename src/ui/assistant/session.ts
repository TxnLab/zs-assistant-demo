/**
 * The assistant's lifecycle, in one place, outside React:
 *
 *   saved grant ─▶ startClient ─▶ loadModels ─▶ createChat     (start)
 *   chat.clear() ─▶ chat.idle() ─▶ stopClient                  (stop)
 *
 * plus Connect (a first grant, a change to it, or a new one after the user
 * switched the app off), the balance, and forgetting the grant. The page
 * reads it through `get`/`subscribe`, like the data store and the chat.
 *
 * Every function that reaches the network or the SDK comes in through
 * `SessionDeps`, so tests swap them for fakes.
 */
import type { Client, NetworkName } from '@txnlab/zerosignal'

import {
  contextPack,
  createApprovals,
  createChat,
  spendingTools,
} from '../../assistant'
import type { Approvals, Chat, ToolDeps } from '../../assistant'
import type { Store } from '../../data'
import {
  NETWORK,
  errorLine,
  forgetGrant,
  loadGrant,
  loadModels,
  openConnect,
  readBalance,
  readSlots,
  saveGrant,
  startClient,
  stopClient,
  toAppGrant,
  waitForGrant,
} from '../../zs'
import type {
  AppGrant,
  AssistantModel,
  ConnectOptions,
  ConnectResult,
} from '../../zs'
import { parseAmount } from './format'

/** The name ZeroSignal shows the user when this app asks to connect. */
export const APP_NAME = 'Spending'

/**
 * How long a stop waits for the chat's answers to finish paying before it
 * cuts them and stops the client. A stopped or cleared answer is read to the
 * end of its turn in the background, which can take a while; one cut before
 * its receipt is read holds a ticket slot until its ticket lapses. Only the next start waits on this: the panel moves on at once.
 */
export const IDLE_WAIT_MS = 45_000

/**
 * When the balance is read again after an answer's payment is sent, on top
 * of the read at once. A payment lands a round or two after it is sent, and
 * until then the chain still shows the answer's reserve locked: one read at
 * once alone would leave the header showing less than the grant holds.
 *
 * The grant is read again at the same times after the user changed it: the
 * node this app reads from can be a moment behind the one that told
 * ZeroSignal the change had landed.
 */
export const BALANCE_REREAD_MS = [4_000, 10_000] as const

/** How often the ticket slots are read again while any is held. */
export const SLOTS_REREAD_MS = 30_000

/**
 * How long after this tab stops paying the slots are read. Its last ticket
 * closes when its settle lands, a round or two after it is sent: read at
 * once, that ticket would still count as held by an earlier answer.
 */
export const SLOTS_AFTER_PAYING_MS = 5_000

/** The grant's ticket slots on chain (`readSlots` in src/zs). */
export interface SlotReading {
  size: number
  open: number
  /** When `open >= size`: when a held slot is expected to free (unix ms). */
  freeAt: number | null
}

export interface SessionDeps {
  network: NetworkName
  openConnect: (opts: ConnectOptions) => Promise<ConnectResult>
  toAppGrant: typeof toAppGrant
  loadGrant: typeof loadGrant
  saveGrant: typeof saveGrant
  forgetGrant: typeof forgetGrant
  startClient: typeof startClient
  stopClient: typeof stopClient
  waitForGrant: typeof waitForGrant
  loadModels: typeof loadModels
  readBalance: typeof readBalance
  readSlots: (client: Client) => Promise<SlotReading>
  createChat: typeof createChat
}

export const realDeps: SessionDeps = {
  network: NETWORK,
  openConnect,
  toAppGrant,
  loadGrant,
  saveGrant,
  forgetGrant,
  startClient,
  stopClient,
  waitForGrant,
  loadModels,
  readBalance,
  readSlots,
  createChat,
}

export type Phase =
  /** Nothing saved: the connect form is the whole panel. */
  | 'not-connected'
  /** Client starting, then models loading. */
  | 'starting'
  /** Start-up failed; `error` says why, and `retry` tries again. */
  | 'failed'
  /** Started, but no operator the user picked serves a model the assistant can use. */
  | 'no-model'
  | 'ready'

export type Balance =
  | { kind: 'none' }
  | { kind: 'reading' }
  | { kind: 'ok'; micro: bigint }
  /** The user switched the app off in ZeroSignal. */
  | { kind: 'off' }
  | { kind: 'error'; message: string }

export interface ConnectForm {
  open: boolean
  /** Which explanation leads the form. */
  reason: 'first' | 'add-money' | 'off'
  /** A ZeroSignal window is open and its answer not yet in. */
  busy: boolean
  /** The last attempt's outcome, or an amount problem. */
  message: string | null
}

export interface SessionState {
  phase: Phase
  grant: AppGrant | null
  error: string | null
  chat: Chat | null
  /**
   * Empty while `ready` when the user moved the app to operators that serve
   * none it can use: the conversation stays, and takes no question.
   */
  models: readonly AssistantModel[]
  modelId: string | null
  web: boolean
  balance: Balance
  connect: ConnectForm
  /** A standing note, such as the browser refusing to keep the grant. */
  notice: string | null
  /**
   * The last reading of the grant's ticket slots, or null before one, or
   * when it could not be read (which then shows nothing and blocks nothing).
   * Counts this tab's own tickets too: see `paying`.
   */
  slots: SlotReading | null
  /**
   * An answer of this tab is still being read or paid for, a stopped one
   * finishing in the background or one of a chat already replaced included.
   * Its tickets are open meanwhile, so `slots` says nothing about earlier,
   * cut-off answers until it is false.
   */
  paying: boolean
}

export interface AssistantSession {
  get(): SessionState
  subscribe(listener: () => void): () => void
  /** The one approvals queue: cards render from it, tools wait on it. */
  approvals: Approvals
  /** The network this build connects on. */
  network: NetworkName
  /** Loads the saved grant, if any, and starts. */
  init(): void
  /** Stops the chat and the client, as on unmount. */
  dispose(): Promise<void>
  /**
   * For a `pagehide` that unloads the page: closes the client at once, as
   * nothing after this runs. Tickets still open stay in the journal, for the
   * next Client that sweeps it.
   */
  closeNow(): void
  /**
   * Must be called synchronously from the click handler: it opens the
   * ZeroSignal window before it returns (see below).
   */
  connect(amountText: string): void
  showConnect(reason: 'add-money'): void
  hideConnect(): void
  retry(): void
  forget(): Promise<void>
  refreshBalance(): Promise<void>
  /** Reads the balance and the models again, keeping the conversation. */
  refreshGrant(): Promise<void>
  setModel(id: string): void
  setWeb(on: boolean): void
}

export interface SessionOptions {
  store: Store
  /** The month on screen, read when a question is sent. */
  month: () => string
  onChanged?: ToolDeps['onChanged']
  deps?: SessionDeps
}

type Models = Awaited<ReturnType<typeof loadModels>>

const closedForm: ConnectForm = {
  open: false,
  reason: 'first',
  busy: false,
  message: null,
}

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err)

const NOT_KEPT =
  'This browser would not save the connection, so you will need to connect again after a reload.'

function resultLine(result: Exclude<ConnectResult, { kind: 'approved' }>) {
  switch (result.kind) {
    case 'denied':
      return 'You declined in ZeroSignal. Nothing was set up.'
    case 'closed':
      return 'The ZeroSignal window was closed before it answered. Nothing was set up.'
    case 'blocked':
      return 'Your browser blocked the ZeroSignal window. Allow pop-ups for this page, then press Connect again.'
    case 'invalid':
      return `ZeroSignal’s answer could not be used: ${result.reason}`
  }
}

/** Waits for `done`, or `ms`, whichever comes first. Never rejects. */
function atMost(done: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    const finish = () => {
      clearTimeout(timer)
      resolve()
    }
    done.then(finish, finish)
  })
}

export function createAssistantSession(opts: SessionOptions): AssistantSession {
  const deps = opts.deps ?? realDeps
  const approvals = createApprovals()
  const listeners = new Set<() => void>()
  let state: SessionState = {
    phase: 'not-connected',
    grant: null,
    error: null,
    chat: null,
    models: [],
    modelId: null,
    web: false,
    balance: { kind: 'none' },
    connect: closedForm,
    notice: null,
    slots: null,
    paying: false,
  }
  let client: Client | null = null
  // Bumped by every start and stop: an async step that finds it changed
  // belongs to a session that has since been replaced, and drops its result.
  let generation = 0
  let starting: AbortController | null = null
  // Numbers each ZeroSignal window, the same way: only the newest one's
  // answer is acted on. The controller closes the window it belongs to.
  let attempt = 0
  let attemptAbort: AbortController | null = null
  // A client holds the grant's lock (`startClient`) until it is stopped,
  // and a start that has not yet answered may hold it too. A start made
  // before they let go would read this tab's own client as another tab's
  // and fail, as React's StrictMode remount or a Forget then Connect would.
  // So starts wait for every stop, and every superseded start, under way.
  let releasing = 0
  let released: Promise<void> = Promise.resolve()
  let opening: Promise<unknown> | null = null
  // The late re-reads of the grant; cleared by every stop.
  const lateReads = new Set<ReturnType<typeof setTimeout>>()
  // Numbers listings of the models: only the newest one's answer is kept.
  let modelsRead = 0
  // The next reading of the slots, while one is held.
  let slotsTimer: ReturnType<typeof setTimeout> | null = null
  // Numbers slot readings: only the newest one's answer is kept.
  let slotsRead = 0
  // Every chat whose answers may still be paying: the current one, and a
  // stopped one until it goes idle (or the stop stops waiting for it).
  const watched = new Map<Chat, () => void>()
  // Turns of the current chat already seen ending with a problem.
  let seenProblems = new Set<string>()
  // A problem turn ended while an answer was paying: read the slots once
  // nothing is.
  let slotsWanted = false

  function set(change: Partial<SessionState>): void {
    state = { ...state, ...change }
    for (const listener of [...listeners]) listener()
  }

  function setForm(change: Partial<ConnectForm>): void {
    set({ connect: { ...state.connect, ...change } })
  }

  /**
   * The form opened for `reason`. A window still open keeps the form busy
   * and its "waiting" line: its answer is still to come, and a second window
   * must not be opened beside it.
   */
  function openForm(reason: ConnectForm['reason']): ConnectForm {
    const busy = attemptAbort !== null
    return {
      open: true,
      reason,
      busy,
      message: busy ? state.connect.message : null,
    }
  }

  /** Closes the ZeroSignal window, if one is open, and ignores its answer. */
  function endAttempt(): void {
    attempt++
    attemptAbort?.abort()
    attemptAbort = null
  }

  const tools = spendingTools({
    store: opts.store,
    approvals,
    now: () => new Date(),
    onChanged: opts.onChanged,
  })

  // Read by the chat when a question is sent, so a change in the picker or
  // the web toggle applies to the next question, never to one under way.
  function currentModel(): AssistantModel {
    return state.models.find((m) => m.id === state.modelId) ?? state.models[0]
  }

  function track(work: Promise<unknown>): void {
    releasing++
    const done = work.then(
      () => void releasing--,
      () => void releasing--,
    )
    released = Promise.all([released, done]).then(() => {})
  }

  // A client that fails to stop has nothing left to give this session; the
  // next one must start regardless.
  async function stopQuietly(c: Client): Promise<void> {
    try {
      await deps.stopClient(c)
    } catch (err) {
      console.warn('Stopping the ZeroSignal client failed:', err)
    }
  }

  /** `approved`: the user approved `grant` in ZeroSignal a moment ago. */
  async function start(grant: AppGrant, approved = false): Promise<void> {
    const mine = ++generation
    starting?.abort()
    const controller = new AbortController()
    starting = controller
    set({
      phase: 'starting',
      grant,
      error: null,
      chat: null,
      models: [],
      modelId: null,
      balance: { kind: 'reading' },
      connect: attemptAbort ? state.connect : closedForm,
      slots: null,
    })

    if (releasing > 0) {
      await released
      if (mine !== generation) return
    }
    const pending = deps.startClient(grant, controller.signal)
    // Registered before the await below, so it runs first: a client that
    // arrives after a stop is stopped here, and never used.
    opening = pending.then(
      (c) => (mine !== generation ? stopQuietly(c) : undefined),
      () => {},
    )
    let started: Client
    try {
      started = await pending
    } catch (err) {
      if (mine !== generation) return
      set({ phase: 'failed', error: errorLine(err) })
      return
    }
    if (mine !== generation) return
    opening = null
    client = started
    if (approved) {
      await deps.waitForGrant(started, controller.signal)
      if (mine !== generation) return
    }
    void refreshBalance()

    let models: Models
    try {
      models = await deps.loadModels(started, controller.signal)
    } catch (err) {
      if (mine !== generation) return
      set({
        phase: 'failed',
        error: `Could not list the models. ${errorLine(err)}`,
      })
      return
    }
    if (mine !== generation) return
    if (models.default) openChat(started, models, models.default)
    else set({ phase: 'no-model' })
    if (approved) readAgainAsItLands(refreshGrant)
  }

  function openChat(c: Client, models: Models, first: AssistantModel): void {
    const mine = generation
    const chat = deps.createChat({
      client: c,
      model: currentModel,
      web: () => state.web,
      tools,
      // The month on screen when the question is asked, not when the chat
      // was made.
      context: () => contextPack(opts.store.get(), opts.month(), new Date()),
      onSettled: () => {
        if (mine !== generation) return
        void refreshBalance()
        readAgainAsItLands(refreshBalance)
      },
    })
    seenProblems = new Set()
    slotsWanted = false
    watch(chat)
    set({
      phase: 'ready',
      chat,
      models: models.choices,
      modelId: first.id,
    })
    void refreshSlots()
  }

  /**
   * Reads again as a payment or a change to the grant lands (see
   * `BALANCE_REREAD_MS`). Reads for a session since replaced are dropped.
   */
  function readAgainAsItLands(read: () => Promise<void>): void {
    const mine = generation
    for (const ms of BALANCE_REREAD_MS) {
      const timer = setTimeout(() => {
        lateReads.delete(timer)
        if (mine === generation) void read()
      }, ms)
      lateReads.add(timer)
    }
  }

  function clearSlotsTimer(): void {
    if (slotsTimer !== null) clearTimeout(slotsTimer)
    slotsTimer = null
  }

  async function refreshSlots(): Promise<void> {
    const c = client
    if (!c) return
    const mine = ++slotsRead
    clearSlotsTimer()
    // A count taken while this tab pays includes its own tickets. Kept, it
    // would show as an earlier answer's the moment the tab stops paying (a
    // question asked straight after a Stop does this), so it is taken then.
    if (anyPaying()) {
      slotsWanted = true
      return
    }
    let reading: SlotReading
    try {
      reading = await deps.readSlots(c)
    } catch (err) {
      if (client !== c || mine !== slotsRead) return
      // Only a reason to say nothing: the question itself still says why it
      // failed, if it does.
      console.warn('Reading the ticket slots failed:', err)
      set({ slots: null })
      return
    }
    if (client !== c || mine !== slotsRead) return
    // A question was sent while the chain was being read.
    if (anyPaying()) {
      slotsWanted = true
      return
    }
    set({ slots: reading })
    if (reading.open <= 0) return
    // Read again while a slot is held, so its notice goes when it frees,
    // and at the time the chain gave for it, if that comes sooner.
    let wait: number = SLOTS_REREAD_MS
    if (reading.open >= reading.size && reading.freeAt !== null) {
      wait = Math.min(wait, Math.max(reading.freeAt - Date.now(), 1_000))
    }
    slotsTimer = setTimeout(() => {
      slotsTimer = null
      if (client === c) void refreshSlots()
    }, wait)
  }

  function anyPaying(): boolean {
    for (const chat of watched.keys()) if (chat.get().paying) return true
    return false
  }

  function watch(chat: Chat): void {
    if (watched.has(chat)) return
    watched.set(
      chat,
      chat.subscribe(() => onChatChange(chat)),
    )
  }

  function unwatch(chat: Chat): void {
    watched.get(chat)?.()
    watched.delete(chat)
    syncPaying()
  }

  /**
   * Keeps `paying` up to date, and once nothing is paying reads the slots
   * if a problem turn asked for it or a slot was last seen held: a reading
   * taken while this tab paid counted its own tickets.
   */
  function syncPaying(): void {
    const paying = anyPaying()
    if (paying === state.paying) return
    set({ paying })
    if (paying) return
    if (slotsWanted || (state.slots?.open ?? 0) > 0) {
      slotsWanted = false
      clearSlotsTimer()
      const c = client
      slotsTimer = setTimeout(() => {
        slotsTimer = null
        if (client === c) void refreshSlots()
      }, SLOTS_AFTER_PAYING_MS)
    }
  }

  function onChatChange(chat: Chat): void {
    if (chat === state.chat) {
      for (const turn of chat.get().turns) {
        if (!turn.result?.problem || seenProblems.has(turn.id)) continue
        seenProblems.add(turn.id)
        // An answer that ended with a problem may have left its ticket open
        // (or failed because every slot was held): worth a look.
        slotsWanted = true
      }
    }
    syncPaying()
    // Nothing was paying (a question refused before it opened, say): its
    // reason is worth reading at once.
    if (slotsWanted && !state.paying) {
      slotsWanted = false
      void refreshSlots()
    }
  }

  /**
   * Ends the answer under way, waits (a bounded time) for the chat's answers
   * to finish paying, then stops the client once its own payments are sent.
   * Never rejects.
   */
  function stop(): Promise<void> {
    generation++
    starting?.abort()
    starting = null
    if (opening) track(opening)
    opening = null
    // Clearing aborts the running answer, and with it any approval it waits on.
    const chat = state.chat
    chat?.clear()
    const old = client
    client = null
    for (const timer of lateReads) clearTimeout(timer)
    lateReads.clear()
    clearSlotsTimer()
    slotsRead++
    set({ chat: null, slots: null })
    const work = (async () => {
      if (chat) {
        // Still watched while it pays, so `paying` (and the page's leave
        // prompt) covers an answer finishing behind a Forget or a restart.
        await atMost(chat.idle(), IDLE_WAIT_MS)
        // Anything still reading now would be read against a closed client:
        // cut it first. A no-op once the chat is idle.
        chat.abort()
        unwatch(chat)
      }
      if (old) await stopQuietly(old)
    })()
    track(work)
    return work
  }

  /**
   * Stops, then starts `grant` unless something else (a Forget, another
   * start) took over the session while the stop was under way.
   */
  async function restart(
    grant: AppGrant,
    change: Partial<SessionState> = {},
    approved = false,
  ): Promise<void> {
    const stopped = stop()
    // Read after stop() has bumped it: any later change is someone else's.
    const mine = generation
    set({ phase: 'starting', grant, error: null, ...change })
    await stopped
    if (mine !== generation) return
    await start(grant, approved)
  }

  /** The client runs, whether or not it has a model to use. */
  const running = () => state.phase === 'ready' || state.phase === 'no-model'

  async function onConnected(
    result: Extract<ConnectResult, { kind: 'approved' }>,
  ): Promise<void> {
    const next = deps.toAppGrant(result)
    const notice = deps.saveGrant(next) ? null : NOT_KEPT
    if (client && running() && state.grant?.token === next.token) {
      // The same grant, with more money or other operators: the conversation
      // carries on.
      set({ connect: closedForm, notice })
      void refreshGrant()
      readAgainAsItLands(refreshGrant)
      return
    }
    // A new grant: the first connect, or the one after a switch-off. The old
    // client can take seconds to finish sending its payments, so the panel
    // says it is starting meanwhile.
    await restart(next, { notice, connect: closedForm }, true)
  }

  async function refreshGrant(): Promise<void> {
    const c = client
    const mine = ++modelsRead
    // First, since the SDK lists models by its last read of the grant.
    await refreshBalance()
    if (!c || client !== c || !running()) return
    let models: Models
    try {
      models = await deps.loadModels(c)
    } catch (err) {
      // The models already listed still stand; an answer says so if one
      // can't be used.
      console.warn('Listing the models again failed:', err)
      return
    }
    if (client !== c || mine !== modelsRead || !running()) return
    if (state.phase === 'no-model') {
      if (models.default) openChat(c, models, models.default)
      return
    }
    // None to use now empties the list and leaves the conversation: an answer
    // under way, or one waiting on an approval, goes on.
    const kept =
      !models.default || models.choices.some((m) => m.id === state.modelId)
    set({
      models: models.choices,
      modelId: kept ? state.modelId : models.default!.id,
    })
  }

  async function refreshBalance(): Promise<void> {
    const c = client
    if (!c) return
    // A re-read keeps showing the last balance rather than flashing "…".
    if (state.balance.kind !== 'ok') set({ balance: { kind: 'reading' } })
    try {
      const micro = await deps.readBalance(c)
      if (client !== c) return
      if (micro === null) {
        set({ balance: { kind: 'off' }, connect: openForm('off') })
        return
      }
      set({ balance: { kind: 'ok', micro } })
    } catch (err) {
      if (client !== c) return
      set({ balance: { kind: 'error', message: message(err) } })
    }
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    approvals,
    network: deps.network,

    init() {
      const saved = deps.loadGrant(deps.network)
      if (saved) {
        void start(saved)
      } else {
        set({ phase: 'not-connected', connect: openForm('first') })
      }
    },

    dispose() {
      endAttempt()
      return stop()
    },

    closeNow() {
      void client?.close().catch((err: unknown) => {
        console.warn('Closing the ZeroSignal client failed:', err)
      })
    },

    connect(amountText) {
      if (state.connect.busy) return
      const amount = parseAmount(amountText)
      if (!amount.ok) {
        setForm({ message: amount.error })
        return
      }
      endAttempt()
      const mine = attempt
      const controller = new AbortController()
      attemptAbort = controller
      setForm({ busy: true, message: 'Waiting for ZeroSignal…' })
      // openConnect() opens the ZeroSignal popup inside this call, and a
      // browser allows a popup only while the click that asked for it is
      // still being handled. So nothing may be awaited before it: not here,
      // and not in the click handler that calls connect().
      deps
        .openConnect({
          appName: APP_NAME,
          cap: amount.micro,
          signal: controller.signal,
        })
        .then(
          async (result) => {
            if (mine !== attempt) return
            attemptAbort = null
            if (result.kind !== 'approved') {
              setForm({ busy: false, message: resultLine(result) })
              return
            }
            setForm({ busy: false, message: null })
            await onConnected(result)
          },
          (err: unknown) => {
            if (mine !== attempt) return
            attemptAbort = null
            setForm({
              busy: false,
              message: `Connecting failed: ${message(err)}`,
            })
          },
        )
    },

    showConnect(reason) {
      set({ connect: openForm(reason) })
    },

    hideConnect() {
      // With no usable grant the form is all there is to show.
      if (!state.grant || state.balance.kind === 'off') return
      // A window still open stays open: its answer is still acted on.
      set({ connect: { ...state.connect, open: false } })
    },

    retry() {
      if (state.grant) void restart(state.grant)
    },

    async forget() {
      // The page lets go of the grant at once; the old client finishes
      // sending its payments behind it. A ZeroSignal window still open is
      // closed, so an approval in it can't bring the grant back.
      endAttempt()
      const stopped = stop()
      deps.forgetGrant()
      set({
        phase: 'not-connected',
        grant: null,
        error: null,
        models: [],
        modelId: null,
        balance: { kind: 'none' },
        connect: openForm('first'),
        notice: null,
      })
      await stopped
    },

    refreshBalance,
    refreshGrant,

    setModel(id) {
      if (state.models.some((m) => m.id === id)) set({ modelId: id })
    },

    setWeb(on) {
      set({ web: on })
    },
  }
}
