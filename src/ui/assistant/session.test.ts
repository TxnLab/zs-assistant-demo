import type { Client } from '@txnlab/zerosignal'

import type { Chat } from '../../assistant'
import { createStore } from '../../data'
import { AccountInUseError, errorLine } from '../../zs'
import type { AppAccount, AssistantModel, ConnectResult } from '../../zs'
import { IDLE_WAIT_MS, createAssistantSession } from './session'
import type { SessionDeps } from './session'

const account: AppAccount = {
  network: 'mainnet',
  address: 'ADDR',
  generation: 1,
  seed: new Uint8Array(32),
}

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

function approved(address: string): ConnectResult {
  return {
    kind: 'approved',
    network: 'mainnet',
    address,
    generation: 1,
    seed: new Uint8Array(32),
  } as unknown as ConnectResult
}

const toAppAccount: SessionDeps['toAppAccount'] = (r) => ({
  network: r.network,
  address: r.address,
  generation: r.generation,
  seed: r.seed,
})

/** A chat whose `idle` the test settles by hand. */
function fakeChat(idle: Promise<void>) {
  return {
    get: () => ({ turns: [], busy: false }),
    subscribe: () => () => {},
    send: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    idle: vi.fn(() => idle),
  } satisfies Chat
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function deps(over: Partial<SessionDeps> = {}): SessionDeps {
  return {
    network: 'mainnet',
    openConnect: vi.fn(),
    toAppAccount: vi.fn(),
    loadAccount: vi.fn(() => account),
    saveAccount: vi.fn(() => true),
    forgetAccount: vi.fn(),
    startClient: vi.fn(async () => ({ close: vi.fn() }) as unknown as Client),
    stopClient: vi.fn(async () => {}),
    loadModels: vi.fn(async () => ({ choices: [], default: null })),
    readBalance: vi.fn(async () => 1_000_000n),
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
      deps: deps({ loadAccount: vi.fn(() => null) }),
    })
    session.init()
    expect(session.get()).toMatchObject({
      phase: 'no-account',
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
  it('a Forget during an account switch does not start the new account', async () => {
    const stopping = deferred<void>()
    const { d, s } = session({
      toAppAccount,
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
      account: { address: 'NEW' },
    })

    void s.forget()
    stopping.resolve()
    await flush()
    expect(d.startClient).toHaveBeenCalledTimes(1)
    expect(s.get()).toMatchObject({ phase: 'no-account', account: null })
  })

  it('a Forget during a retry does not start the account again', async () => {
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
    expect(s.get().phase).toBe('no-account')
  })

  it('a stopClient that rejects still lets the next account start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { d, s } = session({
      toAppAccount,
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
    expect(vi.mocked(d.startClient).mock.calls[1][0].address).toBe('NEW')
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('a start waits for this tab’s own client to let go of the account', async () => {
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

describe('a failed start', () => {
  it('says the account is in use in another tab, in errorLine’s words', async () => {
    const err = new AccountInUseError()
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
    await vi.waitFor(() => expect(s.get().balance.kind).toBe('closed'))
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
      toAppAccount,
      loadAccount: vi.fn(() => null),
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
    expect(d.saveAccount).not.toHaveBeenCalled()
    expect(d.startClient).not.toHaveBeenCalled()
  })

  it('acts only on the newest window’s answer', async () => {
    const first = deferred<ConnectResult>()
    const second = deferred<ConnectResult>()
    const { d, s } = session({
      toAppAccount,
      loadAccount: vi.fn(() => null),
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
    expect(d.saveAccount).not.toHaveBeenCalled()
    second.resolve(approved('NEW'))
    await vi.waitFor(() => expect(d.startClient).toHaveBeenCalledTimes(1))
    expect(vi.mocked(d.startClient).mock.calls[0][0].address).toBe('NEW')
  })

  it('dispose closes an open window', () => {
    const { d, s } = session({
      loadAccount: vi.fn(() => null),
      openConnect: vi.fn(() => new Promise<ConnectResult>(() => {})),
    })
    s.init()
    s.connect('1')
    void s.dispose()
    expect(vi.mocked(d.openConnect).mock.calls[0][0].signal?.aborted).toBe(true)
  })
})

describe('the account lock', () => {
  // Like `startClient`'s Web Lock, which is per origin: a second start for
  // an address rejects while an earlier client for it is still held, in this
  // tab or another, until its `stopClient` finishes.
  function lockedOrigin(otherTab = false) {
    const held = new Set<string>(otherTab ? [account.address] : [])
    const stops: (() => void)[] = []
    const startClient = vi.fn(async (a: AppAccount) => {
      if (held.has(a.address)) throw new AccountInUseError()
      held.add(a.address)
      return { address: a.address, close: vi.fn() } as unknown as Client
    })
    const stopClient = vi.fn(
      (c: Client) =>
        new Promise<void>((resolve) => {
          stops.push(() => {
            held.delete((c as unknown as { address: string }).address)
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
    // waits for it rather than finding the account "in use".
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
      toAppAccount,
      openConnect: vi.fn(async () => approved(account.address)),
    })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
    void s.forget()
    expect(s.get()).toMatchObject({
      phase: 'no-account',
      connect: { open: true, reason: 'first' },
    })
    s.connect('1')
    await vi.waitFor(() => expect(s.get().phase).toBe('starting'))
    await flush()
    expect(lock.startClient).toHaveBeenCalledTimes(1)
    lock.finishStops()
    await vi.waitFor(() => expect(s.get().phase).toBe('no-model'))
  })

  it('another tab holding the account is reported, and Try again asks again', async () => {
    const lock = lockedOrigin(true)
    const { s } = session({ ...lock })
    s.init()
    await vi.waitFor(() => expect(s.get().phase).toBe('failed'))
    expect(s.get().error).toBe(errorLine(new AccountInUseError()))
    s.retry()
    await vi.waitFor(() => expect(lock.startClient).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(s.get().phase).toBe('failed'))
    expect(s.get().error).toBe(errorLine(new AccountInUseError()))
  })
})
