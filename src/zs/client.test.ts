import { MAX_TICKET_MICRO_USDC, NETWORK, ticketSpendGuard } from './client'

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
