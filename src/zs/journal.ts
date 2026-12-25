/**
 * Open tickets, kept in localStorage so they outlive the tab.
 *
 * A ticket is the money set aside for one answer. If the tab closes or
 * reloads before the answer is paid for, its ticket stays open, and the next
 * Client learns of it from this journal: when it expires, which the slots
 * notice shows (`slots.ts`), and how it ended, once it has. Without it (the
 * SDK's default journal lives in memory) the app could only say that a slot
 * is held, not until when.
 *
 * It doesn't end the ticket. That takes a transaction, and the grant's key
 * holds no coin to send one with: the node settles the ticket or lets it
 * lapse, or the user ends it in ZeroSignal.
 *
 * Every field of a record is public on chain. No prompt or answer is in one.
 */
import {
  type ResolvedNetwork,
  type TicketJournal,
  type TicketRecord,
  ownsRecord,
} from '@txnlab/zerosignal'

const KEY = 'zs-assistant-demo:tickets'

// JSON has no bigint and no bytes, and a record holds both (the escrow app's
// id, the receipt's digest). Tagged on the way in and restored on the way out,
// whichever field they are in, so a field a later SDK adds survives too.
function encode(records: TicketRecord[]): string {
  return JSON.stringify(records, (_key, value: unknown) => {
    if (typeof value === 'bigint') return { $bigint: value.toString() }
    if (value instanceof Uint8Array) {
      return { $bytes: btoa(String.fromCharCode(...value)) }
    }
    return value
  })
}

function decode(raw: string | null): TicketRecord[] {
  if (raw === null) return []
  const parsed: unknown = JSON.parse(raw, (_key, value: unknown) => {
    if (typeof value === 'object' && value !== null) {
      const tagged = value as { $bigint?: unknown; $bytes?: unknown }
      if (typeof tagged.$bigint === 'string') return BigInt(tagged.$bigint)
      if (typeof tagged.$bytes === 'string') {
        return Uint8Array.from(atob(tagged.$bytes), (c) => c.charCodeAt(0))
      }
    }
    return value
  })
  return Array.isArray(parsed) ? (parsed as TicketRecord[]) : []
}

// One object for the life of the page. The SDK refuses a second live Client
// over a journal, so that two never sweep the same tickets, but it knows a
// journal by the object: a new one per Client would pass, over the same key.
let journal: TicketJournal | undefined

/** The journal, the same object every time. */
export function localStorageJournal(): TicketJournal {
  return (journal ??= create())
}

function create(): TicketJournal {
  // A read that fails must throw, never answer "no tickets": the SDK would
  // take that to mean nothing is open.
  const read = () => decode(localStorage.getItem(KEY))
  const write = (records: TicketRecord[]) =>
    localStorage.setItem(KEY, encode(records))
  return {
    async put(rec) {
      write([...read().filter((r) => r.ticketId !== rec.ticketId), rec])
    },
    async delete(ticketId) {
      write(read().filter((r) => r.ticketId !== ticketId))
    },
    async list(payer: string, d: ResolvedNetwork) {
      return read()
        .filter((r) => r.payer === payer && ownsRecord(d, r))
        .sort((a, b) => a.createdAt - b.createdAt)
    },
  }
}
