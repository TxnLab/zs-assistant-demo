import { newGrantToken } from '@txnlab/zerosignal'

import {
  GrantInUseError,
  MAX_TICKET_MICRO_USDC,
  NETWORK,
  openConnect,
  startClient,
  stopClient,
  ticketSpendGuard,
  toAppGrant,
} from './client'
import type { ConnectResult } from './client'
import type { AppGrant } from './grant'

const create = vi.hoisted(() => vi.fn())
const connect = vi.hoisted(() => vi.fn())

vi.mock('@txnlab/zerosignal', async (original) => ({
  ...(await original<typeof import('@txnlab/zerosignal')>()),
  Client: { create },
}))
vi.mock('@txnlab/zerosignal/connect', async (original) => ({
  ...(await original<typeof import('@txnlab/zerosignal/connect')>()),
  connect,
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
})

it('expects mainnet when VITE_ZS_NETWORK is unset', () => {
  expect(NETWORK).toBe('mainnet')
})

it('opens the window inside the call, for this build’s network', () => {
  connect.mockReturnValueOnce(new Promise(() => {}))
  void openConnect({ appName: 'Spending', cap: 500_000n })
  expect(connect).toHaveBeenCalledWith({
    appName: 'Spending',
    cap: 500_000n,
    network: 'mainnet',
  })
})

it('keeps the network and the token of an approved result', () => {
  const result = {
    kind: 'approved',
    network: 'mainnet',
    grantToken: 'the-token',
  } as Extract<ConnectResult, { kind: 'approved' }>
  expect(toAppGrant(result)).toEqual({ network: 'mainnet', token: 'the-token' })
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
        // Another process lets it go, so not at once.
        await new Promise((r) => setTimeout(r))
        held.delete(name)
      }
    },
  }
}

/** A grant with a key of its own, and that key's address. */
function madeGrant(): { grant: AppGrant; address: string } {
  const { token, agent } = newGrantToken({ network: 'mainnet' }, '7')
  return { grant: { network: 'mainnet', token }, address: agent }
}
const A = madeGrant()
const B = madeGrant()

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

  it('pays from the grant, by its token alone', async () => {
    const stop = new AbortController()
    await startClient(A.grant, stop.signal)
    const [config, signal] = create.mock.calls[0]
    expect(config.grantToken).toBe(A.grant.token)
    expect(config.spendGuard).toBe(ticketSpendGuard)
    // The token holds these, and a Client refuses them beside one.
    expect(config).not.toHaveProperty('signer')
    expect(config).not.toHaveProperty('grantId')
    expect(signal).toBe(stop.signal)
  })

  it('refuses a second Client for a grant another tab runs, before building one', async () => {
    const first = await startClient(A.grant)
    await expect(startClient(A.grant)).rejects.toBeInstanceOf(GrantInUseError)
    expect(create).toHaveBeenCalledTimes(1)
    await stopClient(first)
  })

  it('names the error, for a check by name', () => {
    const err = new GrantInUseError()
    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('GrantInUseError')
  })

  it('names the lock by the key’s address, never by the token', async () => {
    await startClient(A.grant)
    expect([...locks.held]).toEqual([`zs-assistant-demo:grant:${A.address}`])
  })

  it('frees the grant once stopped, after the payments are waited for', async () => {
    const first = await startClient(A.grant)
    expect(locks.held.size).toBe(1)
    await stopClient(first)
    const raw = first as unknown as ReturnType<typeof fakeClient>
    expect(raw.waitSettles).toHaveBeenCalled()
    expect(raw.close).toHaveBeenCalled()
    // At once: a start right after a stop is the same tab's.
    await expect(startClient(A.grant)).resolves.toBeDefined()
  })

  it('frees the grant when the Client can’t be built', async () => {
    create.mockRejectedValueOnce(new Error('network down'))
    await expect(startClient(A.grant)).rejects.toThrow('network down')
    await expect(startClient(A.grant)).resolves.toBeDefined()
  })

  it('frees the grant even if closing fails', async () => {
    const client = await startClient(A.grant)
    const raw = client as unknown as ReturnType<typeof fakeClient>
    raw.close.mockRejectedValueOnce(new Error('close failed'))
    await expect(stopClient(client)).rejects.toThrow('close failed')
    expect(locks.held.size).toBe(0)
  })

  it('holds each grant’s key apart', async () => {
    const a = await startClient(A.grant)
    const b = await startClient(B.grant)
    expect(locks.held.size).toBe(2)
    await stopClient(a)
    await stopClient(b)
  })

  it('goes on without Web Locks where the browser has none', async () => {
    vi.stubGlobal('navigator', {})
    const a = await startClient(A.grant)
    await expect(startClient(A.grant)).resolves.toBeDefined()
    await stopClient(a)
  })

  it('hands every Client the one journal, so the SDK can refuse a second sweeper', async () => {
    const a = await startClient(A.grant)
    await stopClient(a)
    await startClient(A.grant)
    const journals = create.mock.calls.map(([config]) => config.stores.journal)
    expect(journals).toHaveLength(2)
    expect(journals[0]).toBe(journals[1])
  })
})
