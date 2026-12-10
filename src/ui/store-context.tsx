/**
 * The app has exactly one store. It is created once in `main.tsx` and handed
 * to `<App store={store}>`, which puts it here; the assistant's tools are
 * given the same instance, so a change they make re-renders the page.
 */
import { createContext, useContext, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { SpendingData, Store } from '../data'

const StoreContext = createContext<Store | null>(null)

export function StoreProvider({
  store,
  children,
}: {
  store: Store
  children: ReactNode
}) {
  return <StoreContext value={store}>{children}</StoreContext>
}

/** The store itself, for writes. */
export function useStore(): Store {
  const store = useContext(StoreContext)
  if (!store) throw new Error('useStore() needs a <StoreProvider> above it')
  return store
}

/** The current data. Re-renders whenever anything (user or assistant) writes. */
export function useSpendingData(): SpendingData {
  const store = useStore()
  return useSyncExternalStore(store.subscribe, store.get)
}
