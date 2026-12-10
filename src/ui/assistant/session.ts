/**
 * The assistant's lifecycle, in one place, outside React:
 *
 *   saved account ─▶ startClient ─▶ loadModels ─▶ createChat     (start)
 *   chat.clear() ─▶ stopClient                                   (stop)
 *
 * plus Connect (a first account, a top-up, or a new account after the user
 * switched the app off), the balance, and forgetting the account. The page
 * reads it through `get`/`subscribe`, like the data store and the chat.
 *
 * Every function that reaches the network or the SDK comes in through
 * `SessionDeps`, so tests swap them for fakes.
 */
import type { Client, NetworkName } from '@txnlab/zerosignal'
import type { ConnectResult } from '@txnlab/zerosignal/connect'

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
  forgetAccount,
  loadAccount,
  loadModels,
  openConnect,
  readBalance,
  saveAccount,
  startClient,
  stopClient,
  toAppAccount,
} from '../../zs'
import type { AppAccount, AssistantModel } from '../../zs'
import { parseAmount } from './format'

/** The name ZeroSignal shows the user when this app asks for an account. */
export const APP_NAME = 'Spending'

export interface SessionDeps {
  network: NetworkName
  openConnect: (opts: {
    appName: string
    cap?: bigint
  }) => Promise<ConnectResult>
  toAppAccount: typeof toAppAccount
  loadAccount: typeof loadAccount
  saveAccount: typeof saveAccount
  forgetAccount: typeof forgetAccount
  startClient: typeof startClient
  stopClient: typeof stopClient
  loadModels: typeof loadModels
  readBalance: typeof readBalance
  createChat: typeof createChat
}

export const realDeps: SessionDeps = {
  network: NETWORK,
  openConnect,
  toAppAccount,
  loadAccount,
  saveAccount,
  forgetAccount,
  startClient,
  stopClient,
  loadModels,
  readBalance,
  createChat,
}

export type Phase =
  /** Nothing saved: the connect form is the whole panel. */
  | 'no-account'
  /** Client starting, then models loading. */
  | 'starting'
  /** Start-up failed; `error` says why, and `retry` tries again. */
  | 'failed'
  /** Started, but no node serves a model the assistant can use. */
  | 'no-model'
  | 'ready'

export type Balance =
  | { kind: 'none' }
  | { kind: 'reading' }
  | { kind: 'ok'; micro: bigint }
  /** The account holds no USDC: the user switched the app off in ZeroSignal. */
  | { kind: 'closed' }
  | { kind: 'error'; message: string }

export interface ConnectForm {
  open: boolean
  /** Which explanation leads the form. */
  reason: 'first' | 'add-money' | 'closed'
  /** Waiting for the ZeroSignal window. */
  busy: boolean
  /** The last attempt's outcome, or an amount problem. */
  message: string | null
}

export interface SessionState {
  phase: Phase
  account: AppAccount | null
  error: string | null
  chat: Chat | null
  models: readonly AssistantModel[]
  modelId: string | null
  web: boolean
  balance: Balance
  connect: ConnectForm
  /** A standing note, such as the browser refusing to keep the key. */
  notice: string | null
}

export interface AssistantSession {
  get(): SessionState
  subscribe(listener: () => void): () => void
  /** The one approvals queue: cards render from it, tools wait on it. */
  approvals: Approvals
  /** The network this build connects on. */
  network: NetworkName
  /** Loads the saved account, if any, and starts. */
  init(): void
  /** Stops the chat and the client, as on unmount. */
  dispose(): Promise<void>
  /** Closes the client at once, for `pagehide`: the journal finishes the rest next visit. */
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

const closedForm: ConnectForm = {
  open: false,
  reason: 'first',
  busy: false,
  message: null,
}

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err)

const NOT_KEPT =
  'This browser would not save the app’s key, so you will need to connect again after a reload.'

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

export function createAssistantSession(opts: SessionOptions): AssistantSession {
  const deps = opts.deps ?? realDeps
  const approvals = createApprovals()
  const listeners = new Set<() => void>()
  let state: SessionState = {
    phase: 'no-account',
    account: null,
    error: null,
    chat: null,
    models: [],
    modelId: null,
    web: false,
    balance: { kind: 'none' },
    connect: closedForm,
    notice: null,
  }
  let client: Client | null = null
  // Bumped by every start and stop: an async step that finds it changed
  // belongs to a session that has since been replaced, and drops its result.
  let generation = 0
  let starting: AbortController | null = null

  function set(change: Partial<SessionState>): void {
    state = { ...state, ...change }
    for (const listener of [...listeners]) listener()
  }

  function setForm(change: Partial<ConnectForm>): void {
    set({ connect: { ...state.connect, ...change } })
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

  async function start(account: AppAccount): Promise<void> {
    const mine = ++generation
    starting?.abort()
    const controller = new AbortController()
    starting = controller
    set({
      phase: 'starting',
      account,
      error: null,
      chat: null,
      models: [],
      modelId: null,
      balance: { kind: 'reading' },
      connect: closedForm,
    })

    let started: Client
    try {
      started = await deps.startClient(account, controller.signal)
    } catch (err) {
      if (mine !== generation) return
      set({ phase: 'failed', error: `Could not start: ${message(err)}` })
      return
    }
    if (mine !== generation) {
      void deps.stopClient(started)
      return
    }
    client = started
    void refreshBalance()

    let models: Awaited<ReturnType<typeof loadModels>>
    try {
      models = await deps.loadModels(started, controller.signal)
    } catch (err) {
      if (mine !== generation) return
      set({
        phase: 'failed',
        error: `Could not list the models: ${message(err)}`,
      })
      return
    }
    if (mine !== generation) return
    if (!models.default) {
      set({ phase: 'no-model' })
      return
    }
    const chat = deps.createChat({
      client: started,
      model: currentModel,
      web: () => state.web,
      tools,
      // The month on screen when the question is asked, not when the chat
      // was made.
      context: () => contextPack(opts.store.get(), opts.month(), new Date()),
      onSettled: () => void refreshBalance(),
    })
    set({
      phase: 'ready',
      chat,
      models: models.choices,
      modelId: models.default.id,
    })
  }

  /** Ends the answer under way, then the client once its payments are sent. */
  async function stop(): Promise<void> {
    generation++
    starting?.abort()
    starting = null
    // Clearing aborts the running answer, and with it any approval it waits on.
    state.chat?.clear()
    const old = client
    client = null
    set({ chat: null })
    if (old) await deps.stopClient(old)
  }

  async function onConnected(
    result: Extract<ConnectResult, { kind: 'approved' }>,
  ): Promise<void> {
    const next = deps.toAppAccount(result)
    const notice = deps.saveAccount(next) ? null : NOT_KEPT
    const usable = state.phase === 'ready' || state.phase === 'no-model'
    if (client && usable && state.account?.address === next.address) {
      // The same account, topped up: the conversation carries on.
      set({ account: next, connect: closedForm, notice })
      void refreshBalance()
      return
    }
    // A new account: the first connect, or the one after a switch-off. The
    // old client can take seconds to finish sending its payments, so the
    // panel says it is starting meanwhile.
    const stopped = stop()
    set({ phase: 'starting', account: next, notice, connect: closedForm })
    await stopped
    await start(next)
  }

  async function refreshBalance(): Promise<void> {
    const c = client
    const account = state.account
    if (!c || !account) return
    // A re-read keeps showing the last balance rather than flashing "…".
    if (state.balance.kind !== 'ok') set({ balance: { kind: 'reading' } })
    try {
      const micro = await deps.readBalance(c, account.address)
      if (client !== c) return
      if (micro === null) {
        set({
          balance: { kind: 'closed' },
          connect: { open: true, reason: 'closed', busy: false, message: null },
        })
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
      const saved = deps.loadAccount(deps.network)
      if (saved) {
        void start(saved)
      } else {
        set({
          phase: 'no-account',
          connect: { ...closedForm, open: true, reason: 'first' },
        })
      }
    },

    dispose: stop,

    closeNow() {
      void client?.close()
    },

    connect(amountText) {
      if (state.connect.busy) return
      const amount = parseAmount(amountText)
      if (!amount.ok) {
        setForm({ message: amount.error })
        return
      }
      setForm({ busy: true, message: 'Waiting for ZeroSignal…' })
      // openConnect() opens the ZeroSignal popup inside this call, and a
      // browser allows a popup only while the click that asked for it is
      // still being handled. So nothing may be awaited before it: not here,
      // and not in the click handler that calls connect().
      deps.openConnect({ appName: APP_NAME, cap: amount.micro }).then(
        async (result) => {
          if (result.kind !== 'approved') {
            setForm({ busy: false, message: resultLine(result) })
            return
          }
          setForm({ busy: false, message: null })
          await onConnected(result)
        },
        (err: unknown) =>
          setForm({
            busy: false,
            message: `Connecting failed: ${message(err)}`,
          }),
      )
    },

    showConnect(reason) {
      set({
        connect: { open: true, reason, busy: false, message: null },
      })
    },

    hideConnect() {
      // With no usable account the form is all there is to show.
      if (!state.account || state.balance.kind === 'closed') return
      set({ connect: closedForm })
    },

    retry() {
      const account = state.account
      if (!account) return
      void stop().then(() => start(account))
    },

    async forget() {
      // The page lets go of the account at once; the old client finishes
      // sending its payments behind it.
      const stopped = stop()
      deps.forgetAccount()
      set({
        phase: 'no-account',
        account: null,
        error: null,
        models: [],
        modelId: null,
        balance: { kind: 'none' },
        connect: { ...closedForm, open: true, reason: 'first' },
        notice: null,
      })
      await stopped
    },

    refreshBalance,

    setModel(id) {
      if (state.models.some((m) => m.id === id)) set({ modelId: id })
    },

    setWeb(on) {
      set({ web: on })
    },
  }
}
