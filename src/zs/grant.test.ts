// @vitest-environment jsdom
import { newGrantToken } from '@txnlab/zerosignal'

import type { AppGrant } from './grant'
import { forgetGrant, grantNumber, loadGrant, saveGrant } from './grant'

const KEY = 'zs-assistant-demo:grant'
const grant: AppGrant = {
  network: 'mainnet',
  token: newGrantToken({ network: 'mainnet' }, '42').token,
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

it('keeps a grant between page loads, until it is forgotten', () => {
  expect(loadGrant('mainnet')).toBeNull()
  expect(saveGrant(grant)).toBe(true)
  expect(loadGrant('mainnet')).toEqual(grant)
  forgetGrant()
  expect(loadGrant('mainnet')).toBeNull()
})

it('leaves a grant of another network where it is', () => {
  saveGrant(grant)
  expect(loadGrant('testnet')).toBeNull()
  expect(loadGrant('mainnet')).toEqual(grant)
})

it('removes the account key an earlier version saved, and nothing else', () => {
  localStorage.setItem('zs-assistant-demo:account', '{"seed":"00"}')
  localStorage.setItem('zs-assistant-demo:tickets', '[]')
  saveGrant(grant)
  expect(loadGrant('mainnet')).toEqual(grant)
  expect(localStorage.getItem('zs-assistant-demo:account')).toBeNull()
  expect(localStorage.getItem('zs-assistant-demo:tickets')).toBe('[]')
})

it.each([
  ['nothing JSON can read', '{'],
  ['null', 'null'],
  ['no token', JSON.stringify({ network: 'mainnet' })],
  [
    'a token cut short',
    JSON.stringify({ network: 'mainnet', token: grant.token.slice(0, -4) }),
  ],
])('reads %s as no grant', (_what, saved) => {
  localStorage.setItem(KEY, saved)
  expect(loadGrant('mainnet')).toBeNull()
})

it('says so when the browser won’t keep it', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  expect(saveGrant(grant)).toBe(false)
})

it('names the grant by its number', () => {
  expect(grantNumber(grant)).toBe('42')
})
