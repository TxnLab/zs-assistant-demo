import type { Client } from '@txnlab/zerosignal'

import type { Chat, ChatState, ChatTurn } from '../../assistant'
import { createStore } from '../../data'
import { GrantInUseError, errorLine } from '../../zs'
import type { AppGrant, AssistantModel, ConnectResult } from '../../zs'
import {
  BALANCE_REREAD_MS,
  IDLE_WAIT_MS,
  SLOTS_AFTER_PAYING_MS,
  SLOTS_REREAD_MS,
  createAssistantSession,
} from './session'
import type { SessionDeps, SlotReading } from './session'

const grant: AppGrant = { network: 'mainnet', token: 'TOKEN' }

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const model = { id: 'm' } as AssistantModel

const approved = (grantToken: string): ConnectResult => ({
  kind: 'approved',
  network: 'mainnet',
  grantToken,
})

const toAppGrant: SessionDeps['toAppGrant'] = (r) => ({
  network: r.network,
  token: r.grantToken,
})

/** A chat whose `idle` the test settles by hand. */
function fakeChat(idle: Promise<void>) {
  return {
    get: () => ({ turns: [], busy: false, paying: false }),
    subscribe: () => () => {},
    send: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    idle: vi.fn(() => idle),
    abort: vi.fn(),
  } satisfies Chat
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function deps(over: Partial<SessionDeps> = {}): SessionDeps {
  return {
    network: 'mainnet',
    openConnect: vi.fn(),
    toAppGrant: vi.fn(),
    loadGrant: vi.fn(() => grant),
    saveGrant: vi.fn(() => true),
    forgetGrant: vi.fn(),
    startClient: vi.fn(async () => ({ close: vi.fn() }) as unknown as Client),
    stopClient: vi.fn(async () => {}),
    waitForGrant: vi.fn(async () => {}),
    loadModels: vi.fn(async () => ({ choices: [], default: null })),
    readBalance: vi.fn(async () => 1_000_000n),
    readSlots: vi.fn(async () => ({ size: 2, open: 0, freeAt: null })),
    createChat: vi.fn(),
    ...over,
  }
}

const store = () =>
  createStore({ storage: undefined, now: () => new Date(2026, 11, 10) })

function session(over: Partial<SessionDeps> = {}) {
  const d = deps(over)
  const s = createAssistantSession({
    store: store(),
    month: () => '2026-12',
    deps: d,
  })
  return { d, s }
}

describe('the session lifecycle', () => {
  it('a client that arrives after a stop is stopped, never used', async () => {
    const pending = deferred<Client>()
    const d = deps({ startClient: vi.fn(() => pending.promise) })
    const session = createAssistantSession({
      store: store(),
      month: () => '2026-12',
      deps: d,
    })
    session.init()
    expect(session.get().phase).toBe('starting')
    await vi.waitFor(() => expect(d.startClient).toHaveBeenCalled())
    await session.dispose()

    const late = { close: vi.fn() } as unknown as Client
    pending.resolve(late)
    await vi.waitFor(() => expect(d.stopClient).toHaveBeenCalledWith(late))
    expect(d.loadModels).not.toHaveBeenCalled()
    expect(d.readBalance).not.toHaveBeenCalled()
  })

  it('survives init, dispose, init (React StrictMode) with one live client', async () => {
    const d = deps()
    const session = createAssistantSession({
      store: store(),
      month: () => '2026-12',
      deps: d,
    })
    session.init()
    void session.dispose()
    session.init()
    await vi.waitFor(() => expect(session.get().phase).toBe('no-model'))
    expect(d.startClient).toHaveBeenCalledTimes(2)
    expect(d.loadModels).toHaveBeenCalledTimes(1)
    expect(session.get().balance).toEqual({ kind: 'ok', micro: 1_000_000n })
  })

  it('opens the connect form with nothing saved', () => {
    const session = createAssistantSession({
      store: store(),
      month: () => '2026-12',
      deps: deps({ loadGrant: vi.fn(() => null) }),
    })
    session.init()
    expect(session.get()).toMatchObject({
      phase: 'not-connected',
      connect: { open: true, reason: 'first' },
    })
  })

  it('a balance read for a replaced client is dropped', async () => {
    const read = deferred<bigint | null>()
    const d = deps({ readBalance: vi.fn(() => read.promise) })
    const session = createAssistantSession({
      store: store(),
      month: () => '2026-12',
      deps: d,
    })
    session.init()
    await vi.waitFor(() => expect(d.readBalance).toHaveBeenCalled())
    await session.forget()
    read.resolve(null)
    await Promise.resolve()
    expect(session.get().balance).toEqual({ kind: 'none' })
    expect(session.get().connect.reason).toBe('first')
  })
})

describe('a stop under way', () => {
  it('a Forget during a switch of grants does not start the new one', async () => {
    const stopping = deferred<void>()
    const { d, s } = session({
      toAppGrant,
      openConnect: vi.fn(async () => approved('NEW')),
      stopClient: vi.fn(() => stopping.promise),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    s.showConnect('add-money')
    s.connect('1')
    await vi.waitFor(() => expect(d.stopClient).toHaveBeenCalled())
    expect(s.get()).toMatchObject({
      phase: 'starting',
      grant: { token: 'NEW' },
    })

    void s.forget()
    stopping.resolve()
    await flush()
    expect(d.startClient).toHaveBeenCalledTimes(1)
    expect(s.get()).toMatchObject({ phase: 'not-connected', grant: null })
  })

  it('a Forget during a retry does not start the grant again', async () => {
    const stopping = deferred<void>()
    const { d, s } = session({ stopClient: vi.fn(() => stopping.promise) })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    s.retry()
    expect(s.get().phase).toBe('starting')
    void s.forget()
    stopping.resolve()
    await flush()
    expect(d.startClient).toHaveBeenCalledTimes(1)
    expect(s.get().phase).toBe('not-connected')
  })

  it('a stopClient that rejects still lets the next grant start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { d, s } = session({
      toAppGrant,
      openConnect: vi.fn(async () => approved('NEW')),
      stopClient: vi.fn(async () => {
        throw new Error('close failed')
      }),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    s.showConnect('add-money')
    s.connect('1')
    await vi.waitFor(() => expect(d.startClient).toHaveBeenCalledTimes(2))
    expect(vi.mocked(d.startClient).mock.calls[1][0].token).toBe('NEW')
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('a start waits for this tab’s own client to let go of the grant', async () => {
    const stopping = deferred<void>()
    const { d, s } = session({ stopClient: vi.fn(() => stopping.promise) })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    s.retry()
    await flush()
    expect(d.startClient).toHaveBeenCalledTimes(1)
    stopping.resolve()
    await vi.waitFor(() => expect(d.startClient).toHaveBeenCalledTimes(2))
  })

  it('a start waits for a superseded start to answer (StrictMode’s remount)', async () => {
    const first = deferred<Client>()
    const { d, s } = session({
      startClient: vi
        .fn()
        .mockImplementationOnce(() => first.promise)
        .mockResolvedValue({ close: vi.fn() } as unknown as Client),
    })
    s.init()
    void s.dispose()
    s.init()
    await flush()
    expect(d.startClient).toHaveBeenCalledTimes(1)
    first.reject(new DOMException('aborted', 'AbortError'))
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    expect(d.startClient).toHaveBeenCalledTimes(2)
  })
})

describe('stopping a chat', () => {
  it('clears the chat and waits for it to go idle before stopClient', async () => {
    const idle = deferred<void>()
    const chat = fakeChat(idle.promise)
    const { d, s } = session({
      loadModels: vi.fn(async () => ({ choices: [model], default: model })),
      createChat: vi.fn(() => chat),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    const stopped = s.dispose()
    expect(chat.clear).toHaveBeenCalled()
    await flush()
    expect(d.stopClient).not.toHaveBeenCalled()
    idle.resolve()
    await stopped
    expect(d.stopClient).toHaveBeenCalledTimes(1)
  })

  it('waits for idle no longer than IDLE_WAIT_MS', async () => {
    const chat = fakeChat(new Promise(() => {}))
    const { d, s } = session({
      loadModels: vi.fn(async () => ({ choices: [model], default: model })),
      createChat: vi.fn(() => chat),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    vi.useFakeTimers()
    try {
      void s.dispose()
      await vi.advanceTimersByTimeAsync(IDLE_WAIT_MS - 1)
      expect(d.stopClient).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(d.stopClient).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('tearing down a chat still reading', () => {
  afterEach(() => vi.useRealTimers())

  it('waits the bound, then cuts the chat before stopClient', async () => {
    const chat = fakeChat(new Promise(() => {}))
    const order: string[] = []
    chat.abort.mockImplementation(() => void order.push('abort'))
    const { d, s } = session({
      loadModels: vi.fn(async () => ({ choices: [model], default: model })),
      createChat: vi.fn(() => chat),
      stopClient: vi.fn(async () => void order.push('stopClient')),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    vi.useFakeTimers()
    void s.forget()
    // The panel moves on at once; only the teardown waits.
    expect(s.get().phase).toBe('not-connected')
    await vi.advanceTimersByTimeAsync(IDLE_WAIT_MS - 1)
    expect(chat.abort).not.toHaveBeenCalled()
    expect(d.stopClient).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(order).toEqual(['abort', 'stopClient'])
  })

  it('a run that finishes in time is not cut early, and the stop goes on at once', async () => {
    const idle = deferred<void>()
    const chat = fakeChat(idle.promise)
    const { d, s } = session({
      loadModels: vi.fn(async () => ({ choices: [model], default: model })),
      createChat: vi.fn(() => chat),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    vi.useFakeTimers()
    const stopped = s.dispose()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(chat.abort).not.toHaveBeenCalled()
    idle.resolve()
    await stopped
    // Well before the bound: the cut after idle is a no-op on an idle chat.
    expect(d.stopClient).toHaveBeenCalledTimes(1)
    expect(vi.mocked(chat.abort).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(d.stopClient).mock.invocationCallOrder[0],
    )
  })
})

describe('a failed start', () => {
  it('says the grant is in use in another tab, in errorLine’s words', async () => {
    const err = new GrantInUseError()
    const { s } = session({
      startClient: vi.fn(async () => Promise.reject(err)),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('failed'))
    expect(s.get().error).toBe(errorLine(err))
  })
})

describe('connect attempts', () => {
  it('keeps the form busy while a window is open, whatever else opens it', async () => {
    const result = deferred<ConnectResult>()
    const { d, s } = session({
      openConnect: vi.fn(() => result.promise),
      readBalance: vi.fn(async () => null),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().balance.kind).toBe('off'))
    s.connect('1')
    expect(s.get().connect.busy).toBe(true)
    await s.refreshBalance()
    s.showConnect('add-money')
    expect(s.get().connect).toMatchObject({
      busy: true,
      message: 'Waiting for ZeroSignal…',
    })
    s.connect('1')
    expect(d.openConnect).toHaveBeenCalledTimes(1)
  })

  it('Forget closes the window, and a late approval starts nothing', async () => {
    const result = deferred<ConnectResult>()
    const { d, s } = session({
      toAppGrant,
      loadGrant: vi.fn(() => null),
      openConnect: vi.fn(() => result.promise),
    })
    s.init()
    s.connect('1')
    const { signal } = vi.mocked(d.openConnect).mock.calls[0][0]
    await s.forget()
    expect(signal?.aborted).toBe(true)
    expect(s.get().connect.busy).toBe(false)
    result.resolve(approved('LATE'))
    await flush()
    expect(d.saveGrant).not.toHaveBeenCalled()
    expect(d.startClient).not.toHaveBeenCalled()
  })

  it('acts only on the newest window’s answer', async () => {
    const first = deferred<ConnectResult>()
    const second = deferred<ConnectResult>()
    const { d, s } = session({
      toAppGrant,
      loadGrant: vi.fn(() => null),
      openConnect: vi
        .fn()
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => second.promise),
    })
    s.init()
    s.connect('1')
    await s.forget()
    s.connect('1')
    first.resolve(approved('OLD'))
    await flush()
    expect(d.saveGrant).not.toHaveBeenCalled()
    second.resolve(approved('NEW'))
    await vi.waitFor(() => expect(d.startClient).toHaveBeenCalledTimes(1))
    expect(vi.mocked(d.startClient).mock.calls[0][0].token).toBe('NEW')
  })

  it('dispose closes an open window', () => {
    const { d, s } = session({
      loadGrant: vi.fn(() => null),
      openConnect: vi.fn(() => new Promise<ConnectResult>(() => {})),
    })
    s.init()
    s.connect('1')
    void s.dispose()
    expect(vi.mocked(d.openConnect).mock.calls[0][0].signal?.aborted).toBe(true)
  })
})

describe('a change to the same grant', () => {
  const other = { id: 'other' } as AssistantModel

  async function readyThenChanged(
    after: Awaited<ReturnType<SessionDeps['loadModels']>> | Error,
  ) {
    const loadModels = vi
      .fn<SessionDeps['loadModels']>()
      .mockResolvedValueOnce({ choices: [model, other], default: model })
    if (after instanceof Error) loadModels.mockRejectedValue(after)
    else loadModels.mockResolvedValue(after)
    const { d, s } = session({
      toAppGrant,
      loadModels,
      openConnect: vi.fn(async () => approved(grant.token)),
      createChat: vi.fn(() => fakeChat(Promise.resolve())),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    s.setModel('other')
    vi.mocked(d.readBalance).mockClear()
    s.showConnect('add-money')
    s.connect('1')
    await vi.waitFor(() => expect(loadModels).toHaveBeenCalledTimes(2))
    await flush()
    // The conversation carries on with the client it has.
    expect(d.startClient).toHaveBeenCalledTimes(1)
    expect(d.stopClient).not.toHaveBeenCalled()
    return { d, s, loadModels }
  }

  it('lists the models of the operators picked now, keeping the one in use', async () => {
    const third = { id: 'third' } as AssistantModel
    const { d, s, loadModels } = await readyThenChanged({
      choices: [third, other],
      default: third,
    })
    expect(s.get()).toMatchObject({
      phase: 'ready',
      models: [third, other],
      modelId: 'other',
    })
    // The balance's read is the one the model list then goes by.
    expect(vi.mocked(d.readBalance).mock.invocationCallOrder[0]).toBeLessThan(
      loadModels.mock.invocationCallOrder[1],
    )
  })

  it('moves to the best model when the one in use is gone', async () => {
    const { s } = await readyThenChanged({ choices: [model], default: model })
    expect(s.get()).toMatchObject({ models: [model], modelId: 'm' })
  })

  it('keeps the models it had when they can’t be listed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { s } = await readyThenChanged(new Error('offline'))
    expect(s.get()).toMatchObject({
      phase: 'ready',
      models: [model, other],
      modelId: 'other',
    })
    warn.mockRestore()
  })

  it('lists none when the operators picked now serve none, and keeps the conversation', async () => {
    const { d, s, loadModels } = await readyThenChanged({
      choices: [],
      default: null,
    })
    expect(s.get()).toMatchObject({ phase: 'ready', models: [] })
    expect(s.get().chat).toBe(vi.mocked(d.createChat).mock.results[0].value)

    // Other operators again: the model that was in use is still the one picked.
    loadModels.mockResolvedValue({ choices: [model, other], default: model })
    await s.refreshGrant()
    expect(s.get()).toMatchObject({ models: [model, other], modelId: 'other' })
    expect(d.createChat).toHaveBeenCalledTimes(1)
  })

  it('reads the grant again as the change lands', async () => {
    vi.useFakeTimers()
    try {
      const readBalance = vi
        .fn<SessionDeps['readBalance']>()
        .mockResolvedValue(1_000_000n)
      const { s } = session({
        toAppGrant,
        loadModels: vi.fn(async () => ({ choices: [model], default: model })),
        openConnect: vi.fn(async () => approved(grant.token)),
        createChat: vi.fn(() => fakeChat(Promise.resolve())),
        readBalance,
      })
      s.init()
      await vi.advanceTimersByTimeAsync(0)
      s.connect('5')
      await vi.advanceTimersByTimeAsync(0)
      // The network node read from hasn't seen the money yet.
      expect(s.get().balance).toEqual({ kind: 'ok', micro: 1_000_000n })
      readBalance.mockResolvedValue(5_000_000n)
      await vi.advanceTimersByTimeAsync(BALANCE_REREAD_MS[0])
      expect(s.get().balance).toEqual({ kind: 'ok', micro: 5_000_000n })
      await s.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens a chat when there was no model to use and now there is', async () => {
    const loadModels = vi
      .fn<SessionDeps['loadModels']>()
      .mockResolvedValueOnce({ choices: [], default: null })
      .mockResolvedValue({ choices: [model], default: model })
    const { d, s } = session({
      toAppGrant,
      loadModels,
      openConnect: vi.fn(async () => approved(grant.token)),
      createChat: vi.fn(() => fakeChat(Promise.resolve())),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    s.showConnect('add-money')
    s.connect('1')
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    expect(s.get().modelId).toBe('m')
    expect(d.startClient).toHaveBeenCalledTimes(1)
  })
})

describe('a new grant', () => {
  const connected = (over: Partial<SessionDeps>) => {
    const { d, s } = session({
      loadGrant: vi.fn(() => null),
      toAppGrant,
      loadModels: vi.fn(async () => ({ choices: [model], default: model })),
      openConnect: vi.fn(async () => approved('NEW')),
      createChat: vi.fn(() => fakeChat(Promise.resolve())),
      ...over,
    })
    s.init()
    s.connect('1')
    return { d, s }
  }

  // Read too soon it looks switched off, and serves no models.
  it('is waited for before its balance or its models are read', async () => {
    const there = deferred<void>()
    const { d, s } = connected({ waitForGrant: vi.fn(() => there.promise) })
    await vi.waitFor(() => expect(d.waitForGrant).toHaveBeenCalled())
    await flush()
    expect(s.get().phase).toBe('starting')
    expect(d.readBalance).not.toHaveBeenCalled()
    expect(d.loadModels).not.toHaveBeenCalled()
    there.resolve()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    await s.dispose()
  })

  it('a Forget while it is waited for leaves nothing started', async () => {
    const there = deferred<void>()
    const { d, s } = connected({ waitForGrant: vi.fn(() => there.promise) })
    await vi.waitFor(() => expect(d.waitForGrant).toHaveBeenCalled())
    const forgotten = s.forget()
    there.resolve()
    await forgotten
    await flush()
    expect(s.get().phase).toBe('not-connected')
    expect(d.stopClient).toHaveBeenCalledTimes(1)
    expect(d.loadModels).not.toHaveBeenCalled()
  })

  it('a saved one is not waited for', async () => {
    const { d, s } = session()
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    expect(d.waitForGrant).not.toHaveBeenCalled()
  })
})

describe('the grant’s lock', () => {
  // Like `startClient`'s Web Lock, which is per origin: a second start for
  // a grant rejects while an earlier client for it is still held, in this
  // tab or another, until its `stopClient` finishes.
  function lockedOrigin(otherTab = false) {
    const held = new Set<string>(otherTab ? [grant.token] : [])
    const stops: (() => void)[] = []
    const startClient = vi.fn(async (g: AppGrant) => {
      if (held.has(g.token)) throw new GrantInUseError()
      held.add(g.token)
      return { token: g.token, close: vi.fn() } as unknown as Client
    })
    const stopClient = vi.fn(
      (c: Client) =>
        new Promise<void>((resolve) => {
          stops.push(() => {
            held.delete((c as unknown as { token: string }).token)
            resolve()
          })
        }),
    )
    const finishStops = () => {
      while (stops.length > 0) stops.shift()!()
    }
    return { startClient, stopClient, finishStops }
  }

  const readyDeps = {
    loadModels: vi.fn(async () => ({ choices: [model], default: model })),
    createChat: vi.fn(() => fakeChat(Promise.resolve())),
  }

  it('init, dispose, init (StrictMode) ends ready, not refused', async () => {
    const lock = lockedOrigin()
    const { d, s } = session({ ...readyDeps, ...lock })
    s.init()
    void s.dispose()
    s.init()
    // The first client arrives late and is being stopped: the second start
    // waits for it rather than finding the grant "in use".
    await vi.waitFor(() => expect(lock.stopClient).toHaveBeenCalledTimes(1))
    await flush()
    expect(d.startClient).toHaveBeenCalledTimes(1)
    expect(s.get().phase).toBe('starting')
    lock.finishStops()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    expect(d.startClient).toHaveBeenCalledTimes(2)
  })

  it('a start superseded while it waits never runs', async () => {
    const lock = lockedOrigin()
    const { s } = session({ ...readyDeps, ...lock })
    s.init()
    void s.dispose()
    s.init()
    void s.dispose()
    await vi.waitFor(() => expect(lock.stopClient).toHaveBeenCalledTimes(1))
    lock.finishStops()
    await flush()
    expect(lock.startClient).toHaveBeenCalledTimes(1)
  })

  it('Try again straight after a failed start gets a client', async () => {
    const lock = lockedOrigin()
    lock.startClient.mockRejectedValueOnce(new Error('offline'))
    const { s } = session({ ...readyDeps, ...lock })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('failed'))
    s.retry()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
  })

  it('Check again on a running client waits for it to let go', async () => {
    const lock = lockedOrigin()
    const { s } = session({ ...lock })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    s.retry()
    await flush()
    expect(s.get().phase).toBe('starting')
    lock.finishStops()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    expect(lock.startClient).toHaveBeenCalledTimes(2)
  })

  it('a Forget shows the form at once; only the next start waits', async () => {
    const lock = lockedOrigin()
    const { s } = session({
      ...lock,
      toAppGrant,
      openConnect: vi.fn(async () => approved(grant.token)),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    void s.forget()
    expect(s.get()).toMatchObject({
      phase: 'not-connected',
      connect: { open: true, reason: 'first' },
    })
    s.connect('1')
    await vi.waitFor(() => expect(s.get().phase).toBe('starting'))
    await flush()
    expect(lock.startClient).toHaveBeenCalledTimes(1)
    lock.finishStops()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
  })

  it('another tab holding the grant is reported, and Try again asks again', async () => {
    const lock = lockedOrigin(true)
    const { s } = session({ ...lock })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('failed'))
    expect(s.get().error).toBe(errorLine(new GrantInUseError()))
    s.retry()
    await vi.waitFor(() => expect(lock.startClient).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(s.get().phase).toBe('failed'))
    expect(s.get().error).toBe(errorLine(new GrantInUseError()))
  })
})

/** A chat whose state the test sets by hand. */
function manualChat() {
  let state: ChatState = { turns: [], busy: false, paying: false }
  const listeners = new Set<() => void>()
  const chat: Chat = {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    send: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    idle: vi.fn(async () => {}),
    abort: vi.fn(),
  }
  const update = (change: Partial<ChatState>) => {
    state = { ...state, ...change }
    for (const listener of [...listeners]) listener()
  }
  return { chat, update }
}

function failedTurn(id: string): ChatTurn {
  return {
    id,
    question: 'Hi',
    running: false,
    progress: null,
    result: {
      text: '',
      sources: [],
      activity: [],
      costMicroUsdc: null,
      tokens: null,
      ended: 'failed',
      truncated: false,
      empty: false,
      problem: 'Something went wrong.',
    },
  }
}

const readyWith = (chat: Chat) => ({
  loadModels: vi.fn(async () => ({ choices: [model], default: model })),
  createChat: vi.fn(() => chat),
})

describe('the balance after a payment', () => {
  afterEach(() => vi.useRealTimers())

  it('is read at once, then as the payment lands', async () => {
    const { d, s } = session(readyWith(fakeChat(Promise.resolve())))
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    await flush()
    vi.mocked(d.readBalance).mockClear()
    vi.useFakeTimers()
    const { onSettled } = vi.mocked(d.createChat).mock.calls[0][0]
    onSettled?.()
    expect(d.readBalance).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(BALANCE_REREAD_MS[0] - 1)
    expect(d.readBalance).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(d.readBalance).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(BALANCE_REREAD_MS[1])
    expect(d.readBalance).toHaveBeenCalledTimes(3)
  })

  it('shows the later, higher reading once the reserve is released', async () => {
    const { d, s } = session(readyWith(fakeChat(Promise.resolve())))
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    vi.useFakeTimers()
    vi.mocked(d.readBalance)
      .mockResolvedValueOnce(410_000n)
      .mockResolvedValue(462_713n)
    vi.mocked(d.createChat).mock.calls[0][0].onSettled?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.get().balance).toEqual({ kind: 'ok', micro: 410_000n })
    await vi.advanceTimersByTimeAsync(BALANCE_REREAD_MS[0])
    expect(s.get().balance).toEqual({ kind: 'ok', micro: 462_713n })
  })

  it('a session replaced since drops the late reads', async () => {
    const { d, s } = session(readyWith(fakeChat(Promise.resolve())))
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    vi.useFakeTimers()
    const { onSettled } = vi.mocked(d.createChat).mock.calls[0][0]
    onSettled?.()
    s.retry()
    await vi.waitFor(() => expect(d.createChat).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(0)
    const before = vi.mocked(d.readBalance).mock.calls.length
    await vi.advanceTimersByTimeAsync(BALANCE_REREAD_MS[1] + 1)
    // And the old chat's own late settle starts nothing either.
    onSettled?.()
    await vi.advanceTimersByTimeAsync(BALANCE_REREAD_MS[1] + 1)
    expect(d.readBalance).toHaveBeenCalledTimes(before)
  })

  it('dispose clears the late reads', async () => {
    const { d, s } = session(readyWith(fakeChat(Promise.resolve())))
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    vi.useFakeTimers()
    vi.mocked(d.createChat).mock.calls[0][0].onSettled?.()
    const before = vi.mocked(d.readBalance).mock.calls.length
    await s.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(BALANCE_REREAD_MS[1] + 1)
    expect(d.readBalance).toHaveBeenCalledTimes(before)
  })
})

describe('the ticket slots', () => {
  afterEach(() => vi.useRealTimers())

  const both = (freeAt: number | null): SlotReading => ({
    size: 2,
    open: 2,
    freeAt,
  })

  it('are read once the session is ready', async () => {
    const { d, s } = session({
      ...readyWith(fakeChat(Promise.resolve())),
      readSlots: vi.fn(async () => both(null)),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().slots).toEqual(both(null)))
    const client = await vi.mocked(d.startClient).mock.results[0].value
    expect(d.readSlots).toHaveBeenCalledWith(client)
  })

  it('a reading that fails is no reading', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { d, s } = session({
      ...readyWith(fakeChat(Promise.resolve())),
      readSlots: vi.fn(async () => Promise.reject(new Error('algod down'))),
    })
    s.init()
    await vi.waitFor(() => expect(d.readSlots).toHaveBeenCalled())
    await flush()
    expect(s.get().slots).toBeNull()
    warn.mockRestore()
  })

  it('are read again every 30 s while held, and no more once free', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { d, s } = session({
      ...readyWith(fakeChat(Promise.resolve())),
      readSlots: vi
        .fn()
        .mockResolvedValueOnce(both(Date.now() + 60 * 60_000))
        .mockResolvedValueOnce({ size: 2, open: 1, freeAt: null })
        .mockResolvedValue({ size: 2, open: 0, freeAt: null }),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().slots?.open).toBe(2))
    await vi.advanceTimersByTimeAsync(SLOTS_REREAD_MS)
    expect(s.get().slots?.open).toBe(1)
    await vi.advanceTimersByTimeAsync(SLOTS_REREAD_MS)
    expect(s.get().slots?.open).toBe(0)
    await vi.advanceTimersByTimeAsync(SLOTS_REREAD_MS * 4)
    expect(d.readSlots).toHaveBeenCalledTimes(3)
  })

  it('are read at the time a held slot frees, when that is sooner', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { d, s } = session({
      ...readyWith(fakeChat(Promise.resolve())),
      readSlots: vi
        .fn()
        .mockImplementationOnce(async () => both(Date.now() + 5_000))
        .mockResolvedValue({ size: 2, open: 0, freeAt: null }),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().slots?.open).toBe(2))
    await vi.advanceTimersByTimeAsync(5_100)
    expect(d.readSlots).toHaveBeenCalledTimes(2)
    expect(s.get().slots?.open).toBe(0)
  })

  it('are read after an answer ends with a problem, once its settle can have landed', async () => {
    const { chat, update } = manualChat()
    const { d, s } = session(readyWith(chat))
    s.init()
    await vi.waitFor(() => expect(d.readSlots).toHaveBeenCalledTimes(1))
    await flush()
    vi.useFakeTimers()

    update({ busy: true, paying: true })
    expect(s.get().paying).toBe(true)
    update({ busy: false, turns: [failedTurn('t1')] })
    expect(d.readSlots).toHaveBeenCalledTimes(1)
    update({ paying: false })
    expect(s.get().paying).toBe(false)
    await vi.advanceTimersByTimeAsync(SLOTS_AFTER_PAYING_MS - 1)
    expect(d.readSlots).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(d.readSlots).toHaveBeenCalledTimes(2)

    // The same turn again is not a new problem; a new one is.
    update({ turns: [failedTurn('t1')] })
    expect(d.readSlots).toHaveBeenCalledTimes(2)
    update({ turns: [failedTurn('t1'), failedTurn('t2')] })
    expect(d.readSlots).toHaveBeenCalledTimes(3)
  })

  it('a question asked straight after a Stop does not leave its own ticket counted as an earlier answer’s', async () => {
    const { chat, update } = manualChat()
    // The chain counts whatever is open: this tab's ticket while it pays.
    const readSlots = vi.fn(async () => ({
      size: 4,
      open: chat.get().paying ? 1 : 0,
      freeAt: null,
    }))
    const { s } = session({ ...readyWith(chat), readSlots })
    s.init()
    await vi.waitFor(() => expect(readSlots).toHaveBeenCalledTimes(1))
    await flush()
    vi.useFakeTimers()

    // A stopped answer ends with a problem line, then finishes paying.
    update({ busy: true, paying: true })
    update({ busy: false, turns: [failedTurn('t1')] })
    update({ paying: false })
    // The next question is sent before the read that Stop asked for.
    await vi.advanceTimersByTimeAsync(SLOTS_AFTER_PAYING_MS - 1_000)
    update({ busy: true, paying: true })
    await vi.advanceTimersByTimeAsync(SLOTS_AFTER_PAYING_MS)
    expect(readSlots).toHaveBeenCalledTimes(1)

    update({ busy: false, paying: false })
    expect(s.get().slots?.open).toBe(0)
    await vi.advanceTimersByTimeAsync(SLOTS_AFTER_PAYING_MS)
    expect(readSlots).toHaveBeenCalledTimes(2)
    expect(s.get().slots?.open).toBe(0)
  })

  it('drops a reading the chain answered after a question was sent', async () => {
    const { chat, update } = manualChat()
    const late = deferred<SlotReading>()
    const readSlots = vi
      .fn<SessionDeps['readSlots']>()
      .mockResolvedValueOnce({ size: 4, open: 1, freeAt: null })
      .mockImplementationOnce(() => late.promise)
      .mockResolvedValue({ size: 4, open: 1, freeAt: null })
    const { s } = session({ ...readyWith(chat), readSlots })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    s.init()
    await vi.waitFor(() => expect(s.get().slots?.open).toBe(1))

    // The 30 s read is out when the question is sent, and counts its ticket.
    await vi.advanceTimersByTimeAsync(SLOTS_REREAD_MS)
    expect(readSlots).toHaveBeenCalledTimes(2)
    update({ busy: true, paying: true })
    late.resolve({ size: 4, open: 2, freeAt: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(s.get().slots?.open).toBe(1)

    update({ busy: false, paying: false })
    expect(s.get().slots?.open).toBe(1)
    await vi.advanceTimersByTimeAsync(SLOTS_AFTER_PAYING_MS)
    expect(readSlots).toHaveBeenCalledTimes(3)
  })

  it('keeps `paying` while a stopped chat finishes behind a restart', async () => {
    const { chat, update } = manualChat()
    const idle = deferred<void>()
    vi.mocked(chat.idle).mockImplementation(() => idle.promise)
    const { s } = session(readyWith(chat))
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('ready'))
    update({ paying: true })
    void s.forget()
    expect(s.get().paying).toBe(true)
    update({ paying: false })
    expect(s.get().paying).toBe(false)
    idle.resolve()
  })
})
