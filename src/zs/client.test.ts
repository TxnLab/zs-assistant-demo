import {
  AccountInUseError,
  MAX_TICKET_MICRO_USDC,
  NETWORK,
  startClient,
  stopClient,
  ticketSpendGuard,
} from './client'
import type { AppAccount } from './account'

const create = vi.hoisted(() => vi.fn())

vi.mock('@txnlab/zerosignal', async (original) => ({
  ...(await original<typeof import('@txnlab/zerosignal')>()),
  Client: { create },
}))
vi.mock('@txnlab/zerosignal/connect', async (original) => ({
  ...(await original<typeof import('@txnlab/zerosignal/connect')>()),
  connectSigner: () => ({}),
}))

describe('ticketSpendGuard', () => {
  it('admits an answer expected to cost up to the cap, and no more', () => {
    expect(() => ticketSpendGuard.admit(MAX_TICKET_MICRO_USDC)).not.toThrow()
    expect(() => ticketSpendGuard.admit(MAX_TICKET_MICRO_USDC + 1)).toThrow()
  })

  it('takes a ticket priced up to the cap, and no more', () => {
    expect(() => ticketSpendGuard.reserve('t', 1)).not.toThrow()
    expect(() =>
      ticketSpendGuard.reserve('t', MAX_TICKET_MICRO_USDC),
    ).not.toThrow()
    expect(() =>
      ticketSpendGuard.reserve('t', MAX_TICKET_MICRO_USDC + 1),
    ).toThrow()
  })

  it('refuses a free ticket', () => {
    expect(() => ticketSpendGuard.reserve('t', 0)).toThrow()
  })
})

it('expects mainnet when VITE_ZS_NETWORK is unset', () => {
  expect(NETWORK).toBe('mainnet')
})

/** Web Locks as a browser has them, shared by every "tab" in the test. */
function fakeLocks() {
  const held = new Set<string>()
  return {
    held,
    async request(
      name: string,
      opts: { ifAvailable?: boolean },
      callback: (lock: { name: string } | null) => unknown,
    ) {
      if (held.has(name)) {
        if (!opts.ifAvailable) throw new Error('the fake only does ifAvailable')
        return callback(null)
      }
      held.add(name)
      try {
        return await callback({ name })
      } finally {
        held.delete(name)
      }
    },
  }
}

const account = (address: string): AppAccount => ({
  network: 'mainnet',
  address,
  generation: 0,
  seed: new Uint8Array(32),
})

function fakeClient() {
  return {
    waitSettles: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }
}

describe('startClient and stopClient', () => {
  let locks: ReturnType<typeof fakeLocks>

  beforeEach(() => {
    locks = fakeLocks()
    vi.stubGlobal('navigator', { locks })
    create.mockReset()
    create.mockImplementation(async () => fakeClient())
  })
  afterEach(() => vi.unstubAllGlobals())

  it('refuses a second Client for an account another tab runs, before building one', async () => {
    const first = await startClient(account('A'))
    await expect(startClient(account('A'))).rejects.toBeInstanceOf(
      AccountInUseError,
    )
    expect(create).toHaveBeenCalledTimes(1)
    await stopClient(first)
  })

  it('names the error, for a check by name', () => {
    const err = new AccountInUseError()
    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('AccountInUseError')
  })

  it('frees the account once stopped, after the payments are waited for', async () => {
    const first = await startClient(account('A'))
    expect(locks.held.has('zs-assistant-demo:account:A')).toBe(true)
    await stopClient(first)
    const raw = first as unknown as ReturnType<typeof fakeClient>
    expect(raw.waitSettles).toHaveBeenCalled()
    expect(raw.close).toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(locks.held.has('zs-assistant-demo:account:A')).toBe(false),
    )
    await expect(startClient(account('A'))).resolves.toBeDefined()
  })

  it('frees the account when the Client can’t be built', async () => {
    create.mockRejectedValueOnce(new Error('network down'))
    await expect(startClient(account('A'))).rejects.toThrow('network down')
    await vi.waitFor(() => expect(locks.held.size).toBe(0))
    await expect(startClient(account('A'))).resolves.toBeDefined()
  })

  it('frees the account even if closing fails', async () => {
    const client = await startClient(account('A'))
    const raw = client as unknown as ReturnType<typeof fakeClient>
    raw.close.mockRejectedValueOnce(new Error('close failed'))
    await expect(stopClient(client)).rejects.toThrow('close failed')
    await vi.waitFor(() => expect(locks.held.size).toBe(0))
  })

  it('holds each account apart', async () => {
    const a = await startClient(account('A'))
    const b = await startClient(account('B'))
    expect(locks.held.size).toBe(2)
    await stopClient(a)
    await stopClient(b)
  })

  it('goes on without Web Locks where the browser has none', async () => {
    vi.stubGlobal('navigator', {})
    const a = await startClient(account('A'))
    await expect(startClient(account('A'))).resolves.toBeDefined()
    await stopClient(a)
  })

  it('hands every Client the one journal, so the SDK can refuse a second sweeper', async () => {
    const a = await startClient(account('A'))
    await stopClient(a)
    await startClient(account('A'))
    const journals = create.mock.calls.map(([config]) => config.stores.journal)
    expect(journals).toHaveLength(2)
    expect(journals[0]).toBe(journals[1])
  })
})
