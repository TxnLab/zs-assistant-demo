import { STORAGE_KEY, createStore } from './store'
import { seedData } from './seed'

const NOW = () => new Date(2026, 11, 10, 9, 0)

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

describe('createStore', () => {
  it('starts from the seed and saves it', () => {
    const storage = memoryStorage()
    const store = createStore({ storage, now: NOW })
    expect(store.get()).toEqual(seedData(NOW()))
    expect(JSON.parse(storage.map.get(STORAGE_KEY)!).v).toBe(1)
  })

  it('returns the same object until something changes', () => {
    const store = createStore({ storage: memoryStorage(), now: NOW })
    expect(store.get()).toBe(store.get())
    const before = store.get()
    store.setBudget('Dining', 1)
    expect(store.get()).not.toBe(before)
    expect(store.get()).toBe(store.get())
  })

  it('round-trips edits through storage', () => {
    const storage = memoryStorage()
    const a = createStore({ storage, now: NOW })
    const id = a.get().transactions.find((t) => t.category === null)!.id
    a.setCategory([id], 'Dining')
    a.setBudget('Health', 12000)
    a.setBudget('Groceries', null)
    const b = createStore({ storage, now: NOW })
    expect(b.get()).toEqual(a.get())
    expect(b.get().transactions.find((t) => t.id === id)!.category).toBe(
      'Dining',
    )
    expect(
      b.get().budgets.find((x) => x.category === 'Health')!.monthlyCents,
    ).toBe(12000)
    expect(b.get().budgets.some((x) => x.category === 'Groceries')).toBe(false)
  })

  it('keeps saved data over a newer seed', () => {
    const storage = memoryStorage()
    createStore({ storage, now: NOW }).setBudget('Health', 5)
    const later = createStore({ storage, now: () => new Date(2027, 5, 1) })
    expect(
      later.get().budgets.find((x) => x.category === 'Health')!.monthlyCents,
    ).toBe(5)
    expect(later.get().transactions.at(-1)!.date).toBe('2026-12-10')
  })

  describe('saved data it cannot trust', () => {
    const fresh = seedData(NOW())
    const good = { v: 1, ...fresh }
    const cases: [string, string][] = [
      ['not JSON', '{nope'],
      ['JSON null', 'null'],
      ['another version', JSON.stringify({ ...good, v: 2 })],
      ['no version', JSON.stringify(fresh)],
      ['missing budgets', JSON.stringify({ v: 1, transactions: [] })],
      [
        'a bad row',
        JSON.stringify({
          ...good,
          transactions: [{ ...good.transactions[0], amountCents: 1.5 }],
        }),
      ],
      [
        'an unknown category',
        JSON.stringify({
          ...good,
          transactions: [{ ...good.transactions[0], category: 'Pets' }],
        }),
      ],
      [
        'a duplicate id',
        JSON.stringify({
          ...good,
          transactions: [good.transactions[0], good.transactions[0]],
        }),
      ],
      [
        'a negative budget',
        JSON.stringify({
          ...good,
          budgets: [{ category: 'Dining', monthlyCents: -1 }],
        }),
      ],
    ]
    it.each(cases)('replaces %s with a fresh seed', (_name, raw) => {
      const storage = memoryStorage({ [STORAGE_KEY]: raw })
      const store = createStore({ storage, now: NOW })
      expect(store.get()).toEqual(fresh)
      expect(storage.map.get(STORAGE_KEY)).toBe(JSON.stringify(good))
    })
  })

  describe('storage that is absent or broken', () => {
    it('works in memory with no storage', () => {
      const store = createStore({ storage: undefined, now: NOW })
      store.setBudget('Health', 7)
      expect(store.get().budgets.some((b) => b.monthlyCents === 7)).toBe(true)
    })

    it('survives a storage that throws on every call', () => {
      const boom = () => {
        throw new Error('blocked')
      }
      const store = createStore({
        storage: { getItem: boom, setItem: boom, removeItem: boom },
        now: NOW,
      })
      expect(store.get()).toEqual(seedData(NOW()))
      const id = store.get().transactions[0].id
      expect(() => store.setCategory([id], 'Other')).not.toThrow()
      expect(store.get().transactions[0].category).toBe('Other')
      expect(() => store.reset()).not.toThrow()
    })

    it('survives a global localStorage that throws on access', () => {
      const original = Object.getOwnPropertyDescriptor(
        globalThis,
        'localStorage',
      )
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError')
        },
      })
      try {
        const store = createStore({ now: NOW })
        expect(store.get().transactions.length).toBeGreaterThan(0)
      } finally {
        if (original)
          Object.defineProperty(globalThis, 'localStorage', original)
        else Reflect.deleteProperty(globalThis, 'localStorage')
      }
    })
  })

  describe('setCategory', () => {
    it('files rows, reports unknown ids and does not mutate old data', () => {
      const store = createStore({ storage: memoryStorage(), now: NOW })
      const before = store.get()
      const target = before.transactions.find((t) => t.category === null)!
      const res = store.setCategory([target.id, 'nope', target.id], 'Groceries')
      expect(res.missing).toEqual(['nope'])
      expect(res.changed).toEqual([{ ...target, category: 'Groceries' }])
      expect(target.category).toBeNull()
      expect(
        before.transactions.find((t) => t.id === target.id)!.category,
      ).toBeNull()
      expect(store.get().transactions.find((t) => t.id === target.id)).toBe(
        res.changed[0],
      )
    })

    it('un-files with null', () => {
      const store = createStore({ storage: memoryStorage(), now: NOW })
      const id = store.get().transactions[0].id
      store.setCategory([id], null)
      expect(store.get().transactions[0].category).toBeNull()
    })

    it('leaves untouched rows as the same objects', () => {
      const store = createStore({ storage: memoryStorage(), now: NOW })
      const before = store.get()
      store.setCategory([before.transactions[0].id], 'Other')
      expect(store.get().transactions[1]).toBe(before.transactions[1])
    })

    it('does not notify, save or change identity when nothing changes', () => {
      const storage = memoryStorage()
      const store = createStore({ storage, now: NOW })
      const listener = vi.fn()
      store.subscribe(listener)
      const before = store.get()
      const set = vi.spyOn(storage, 'setItem')
      const row = before.transactions[0]
      const res = store.setCategory([row.id, 'nope'], row.category)
      expect(res).toEqual({ changed: [], missing: ['nope'] })
      expect(store.get()).toBe(before)
      expect(listener).not.toHaveBeenCalled()
      expect(set).not.toHaveBeenCalled()
    })
  })

  describe('setBudget', () => {
    it('adds, replaces and removes', () => {
      const store = createStore({ storage: memoryStorage(), now: NOW })
      store.setBudget('Health', 9000)
      expect(store.get().budgets.at(-1)).toEqual({
        category: 'Health',
        monthlyCents: 9000,
      })
      store.setBudget('Health', 9500)
      expect(
        store.get().budgets.filter((b) => b.category === 'Health'),
      ).toEqual([{ category: 'Health', monthlyCents: 9500 }])
      store.setBudget('Health', null)
      expect(store.get().budgets.some((b) => b.category === 'Health')).toBe(
        false,
      )
    })

    it('does not notify when the budget is already that', () => {
      const store = createStore({ storage: memoryStorage(), now: NOW })
      const listener = vi.fn()
      store.subscribe(listener)
      store.setBudget('Travel', null)
      store.setBudget(
        'Dining',
        store.get().budgets.find((b) => b.category === 'Dining')!.monthlyCents,
      )
      expect(listener).not.toHaveBeenCalled()
    })

    it('refuses fractional or negative cents', () => {
      const store = createStore({ storage: memoryStorage(), now: NOW })
      expect(() => store.setBudget('Dining', 10.5)).toThrow(RangeError)
      expect(() => store.setBudget('Dining', -5)).toThrow(RangeError)
    })
  })

  describe('subscribe and reset', () => {
    it('notifies until unsubscribed', () => {
      const store = createStore({ storage: memoryStorage(), now: NOW })
      const listener = vi.fn()
      const off = store.subscribe(listener)
      store.setBudget('Health', 1)
      expect(listener).toHaveBeenCalledTimes(1)
      off()
      store.setBudget('Health', 2)
      expect(listener).toHaveBeenCalledTimes(1)
    })

    it('resets to the seed for the current day and saves it', () => {
      const storage = memoryStorage()
      let day = new Date(2026, 11, 10)
      const store = createStore({ storage, now: () => day })
      store.setBudget('Health', 1)
      store.setCategory([store.get().transactions[0].id], null)
      day = new Date(2026, 11, 11)
      const listener = vi.fn()
      store.subscribe(listener)
      store.reset()
      expect(store.get()).toEqual(seedData(day))
      expect(listener).toHaveBeenCalledTimes(1)
      expect(createStore({ storage, now: NOW }).get()).toEqual(seedData(day))
    })
  })

  describe('another tab', () => {
    // Two tabs share one localStorage; the browser tells each about the
    // other's writes with a `storage` event on its own window.
    function twoTabs() {
      const storage = memoryStorage()
      const eventsA = new EventTarget()
      const a = createStore({ storage, now: NOW, events: eventsA })
      const b = createStore({ storage, now: NOW, events: new EventTarget() })
      const tell = (key: string | null = STORAGE_KEY) =>
        eventsA.dispatchEvent(new StorageEvent('storage', { key }))
      return { storage, a, b, tell }
    }

    it('takes in what the other tab saved, and tells its listeners', () => {
      const { a, b, tell } = twoTabs()
      const listener = vi.fn()
      a.subscribe(listener)
      b.setBudget('Health', 4200)
      tell()
      expect(listener).toHaveBeenCalledTimes(1)
      expect(a.get()).toEqual(b.get())
    })

    it('saves over neither the other tab’s change nor its own', () => {
      const { storage, a, b, tell } = twoTabs()
      b.setBudget('Health', 4200)
      tell()
      a.setBudget('Travel', 100)
      const saved = createStore({ storage, now: NOW }).get().budgets
      expect(saved).toContainEqual({ category: 'Health', monthlyCents: 4200 })
      expect(saved).toContainEqual({ category: 'Travel', monthlyCents: 100 })
    })

    it('ignores other keys, removals and data that does not validate', () => {
      const { storage, a, tell } = twoTabs()
      const listener = vi.fn()
      a.subscribe(listener)
      const before = a.get()
      tell('some-other-key')
      storage.map.set(STORAGE_KEY, '{"v":1,"transactions":"nope"}')
      tell()
      storage.map.delete(STORAGE_KEY)
      tell()
      tell(null)
      expect(listener).not.toHaveBeenCalled()
      expect(a.get()).toBe(before)
    })

    it('listens to nothing when a storage is passed in without events', () => {
      const add = vi.spyOn(window, 'addEventListener')
      try {
        createStore({ storage: memoryStorage(), now: NOW })
        expect(add).not.toHaveBeenCalledWith('storage', expect.anything())
      } finally {
        add.mockRestore()
      }
    })
  })
})
