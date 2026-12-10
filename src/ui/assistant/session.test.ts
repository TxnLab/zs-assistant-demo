import type { Client } from '@txnlab/zerosignal'

import { createStore } from '../../data'
import type { AppAccount } from '../../zs'
import { createAssistantSession } from './session'
import type { SessionDeps } from './session'

const account: AppAccount = {
  network: 'mainnet',
  address: 'ADDR',
  generation: 1,
  seed: new Uint8Array(32),
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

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
