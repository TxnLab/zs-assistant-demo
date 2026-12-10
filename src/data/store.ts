import { seedData } from './seed'
import { CATEGORIES } from './types'
import type { Budget, Category, SpendingData, Transaction } from './types'

export interface Store {
  /** The same object until something changes, so React's useSyncExternalStore can read it. */
  get(): SpendingData
  subscribe(listener: () => void): () => void
  /** Files rows under a category (null un-files them). Unknown ids are reported, not thrown. */
  setCategory(
    ids: readonly string[],
    category: Category | null,
  ): { changed: Transaction[]; missing: string[] }
  /** Sets a category's monthly budget; null removes it. */
  setBudget(category: Category, monthlyCents: number | null): void
  /** Back to the sample data, as seeded today. */
  reset(): void
}

type StoreStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Where `storage` events arrive: `window`, unless a test passes its own. */
type StorageEvents = Pick<
  EventTarget,
  'addEventListener' | 'removeEventListener'
>

export const STORAGE_KEY = 'zs-assistant-demo:data'
const VERSION = 1

function isCategory(v: unknown): v is Category {
  return typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v)
}

function isTransaction(v: unknown): v is Transaction {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Record<string, unknown>
  return (
    typeof t.id === 'string' &&
    typeof t.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
    typeof t.merchant === 'string' &&
    typeof t.memo === 'string' &&
    Number.isInteger(t.amountCents) &&
    (t.category === null || isCategory(t.category))
  )
}

function isBudget(v: unknown): v is Budget {
  if (typeof v !== 'object' || v === null) return false
  const b = v as Record<string, unknown>
  return (
    isCategory(b.category) &&
    Number.isInteger(b.monthlyCents) &&
    (b.monthlyCents as number) >= 0
  )
}

/** Returns the saved data, or null for anything that is not trustworthy. */
function parse(raw: string | null): SpendingData | null {
  if (raw === null) return null
  try {
    const v: unknown = JSON.parse(raw)
    if (typeof v !== 'object' || v === null) return null
    const o = v as Record<string, unknown>
    if (o.v !== VERSION) return null
    if (!Array.isArray(o.transactions) || !Array.isArray(o.budgets)) return null
    if (!o.transactions.every(isTransaction) || !o.budgets.every(isBudget)) {
      return null
    }
    const ids = new Set(o.transactions.map((t: Transaction) => t.id))
    const cats = new Set(o.budgets.map((b: Budget) => b.category))
    if (ids.size !== o.transactions.length || cats.size !== o.budgets.length) {
      return null
    }
    return { transactions: o.transactions, budgets: o.budgets }
  } catch {
    return null
  }
}

function defaultEvents(): StorageEvents | undefined {
  return typeof window === 'undefined' ? undefined : window
}

function defaultStorage(): StoreStorage | undefined {
  // Merely reading `localStorage` throws when site data is blocked.
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function createStore(
  opts: {
    storage?: StoreStorage
    now?: () => Date
    /**
     * Where another tab's writes to `storage` are announced. Defaults to
     * `window` with the default storage, and to none with a storage passed
     * in, whose writes no other tab sees.
     */
    events?: StorageEvents
  } = {},
): Store {
  const storage = 'storage' in opts ? opts.storage : defaultStorage()
  const events =
    'events' in opts
      ? opts.events
      : 'storage' in opts
        ? undefined
        : defaultEvents()
  const now = opts.now ?? (() => new Date())
  const listeners = new Set<() => void>()

  function save(data: SpendingData): void {
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify({ v: VERSION, ...data }))
    } catch {
      // Private windows and full quotas: the session carries on in memory.
    }
  }

  function read(): SpendingData | null {
    try {
      return parse(storage?.getItem(STORAGE_KEY) ?? null)
    } catch {
      // An unreadable store is treated like an empty one.
      return null
    }
  }

  // Saved data that is missing, unreadable or fails validation is replaced
  // by the seed, and the seed is written over it: whatever the user had
  // changed in it is gone.
  function load(): SpendingData {
    const saved = read()
    if (saved) return saved
    const fresh = seedData(now())
    save(fresh)
    return fresh
  }

  let data = load()

  function emit(): void {
    for (const l of [...listeners]) l()
  }

  function commit(next: SpendingData): void {
    data = next
    save(next)
    emit()
  }

  // Every save writes the whole copy this tab holds, so a tab that never
  // heard another's change would write over it with its next one. Another
  // tab's save is taken in here as it happens. One that does not validate,
  // or a removal, is not: this tab keeps what it has, and its next change
  // writes that back.
  events?.addEventListener('storage', (e) => {
    if ((e as StorageEvent).key !== STORAGE_KEY) return
    const saved = read()
    if (!saved) return
    data = saved
    emit()
  })

  return {
    get: () => data,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setCategory(ids, category) {
      const wanted = new Set(ids)
      const known = new Set(data.transactions.map((t) => t.id))
      const missing = [...wanted].filter((id) => !known.has(id))
      const changed: Transaction[] = []
      const transactions = data.transactions.map((t) => {
        if (!wanted.has(t.id) || t.category === category) return t
        const updated = { ...t, category }
        changed.push(updated)
        return updated
      })
      if (changed.length > 0) commit({ ...data, transactions })
      return { changed, missing }
    },
    setBudget(category, monthlyCents) {
      if (
        monthlyCents !== null &&
        (!Number.isInteger(monthlyCents) || monthlyCents < 0)
      ) {
        throw new RangeError(
          'A budget is a whole, non-negative number of cents',
        )
      }
      const existing = data.budgets.find((b) => b.category === category)
      if (monthlyCents === null) {
        if (!existing) return
        commit({
          ...data,
          budgets: data.budgets.filter((b) => b.category !== category),
        })
        return
      }
      if (existing?.monthlyCents === monthlyCents) return
      commit({
        ...data,
        budgets: existing
          ? data.budgets.map((b) =>
              b.category === category ? { category, monthlyCents } : b,
            )
          : [...data.budgets, { category, monthlyCents }],
      })
    },
    reset() {
      commit(seedData(now()))
    },
  }
}
