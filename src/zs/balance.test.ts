import type { Client } from '@txnlab/zerosignal'

import {
  GRANT_LANDS_MS,
  GRANT_POLL_MS,
  readBalance,
  waitForGrant,
} from './balance'

const clientWith = (reading: unknown) =>
  ({ grant: async () => reading }) as unknown as Pick<Client, 'grant'>

const grant = { active: true, balance: 420_000n }
const key = { active: true }

it('is what the grant has left', async () => {
  expect(await readBalance(clientWith({ grant, key }))).toBe(420_000n)
  expect(
    await readBalance(clientWith({ grant: { ...grant, balance: 0n }, key })),
  ).toBe(0n)
})

it.each([
  ['the grant is closed', { grant: null, key: null }],
  ['the grant is switched off', { grant: { ...grant, active: false }, key }],
  ['the app’s key is gone', { grant, key: null }],
  ['the app’s key is switched off', { grant, key: { active: false } }],
])('is null when %s', async (_what, reading) => {
  expect(await readBalance(clientWith(reading))).toBeNull()
})

it('rejects when the chain can’t be read, rather than say the app is off', async () => {
  const client = {
    grant: async () => {
      throw new Error('algod down')
    },
  } as unknown as Pick<Client, 'grant'>
  await expect(readBalance(client)).rejects.toThrow('algod down')
})

describe('waitForGrant', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const missing = { grant: null, key: null }

  function waiting(read: () => Promise<unknown>, signal?: AbortSignal) {
    const reads = vi.fn(read)
    const client = { grant: reads } as unknown as Pick<Client, 'grant'>
    let done = false
    void waitForGrant(client, signal).then(() => (done = true))
    return { reads, isDone: () => done }
  }

  it('returns at once when the grant is there', async () => {
    const { reads, isDone } = waiting(async () => ({ grant, key }))
    await vi.advanceTimersByTimeAsync(0)
    expect(isDone()).toBe(true)
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('reads again until it is, through a read that fails', async () => {
    const answers = [
      async () => missing,
      async () => Promise.reject(new Error('algod down')),
      async () => ({ grant, key }),
    ]
    const { reads, isDone } = waiting(() => answers.shift()!())
    await vi.advanceTimersByTimeAsync(GRANT_POLL_MS)
    expect(isDone()).toBe(false)
    await vi.advanceTimersByTimeAsync(GRANT_POLL_MS)
    expect(isDone()).toBe(true)
    expect(reads).toHaveBeenCalledTimes(3)
  })

  it('gives up without an error', async () => {
    const { isDone } = waiting(async () => missing)
    await vi.advanceTimersByTimeAsync(GRANT_LANDS_MS)
    expect(isDone()).toBe(true)
  })

  it('stops reading once aborted', async () => {
    const stop = new AbortController()
    const { reads, isDone } = waiting(async () => missing, stop.signal)
    await vi.advanceTimersByTimeAsync(0)
    stop.abort()
    await vi.advanceTimersByTimeAsync(GRANT_POLL_MS)
    expect(isDone()).toBe(true)
    expect(reads).toHaveBeenCalledTimes(1)
  })
})
