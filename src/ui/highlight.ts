/**
 * Briefly marks rows and categories that changed without the user touching
 * them (the assistant recategorising rows or setting a budget), so the eye can
 * find what moved. Store-independent on purpose: whoever makes a change
 * decides whether it deserves a highlight, and the user's own edits in a
 * control never do.
 *
 *   highlight(['t0042', 't0057'])          // two transaction rows
 *   highlight([categoryKey('Dining')])     // a category's row and budget
 *
 * A key highlighted again while still lit stays lit and gets a fresh timer.
 */
import { useSyncExternalStore } from 'react'
import type { Category } from '../data'

export const HIGHLIGHT_MS = 2400

const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The key a category's row in the category list answers to. */
export function categoryKey(category: Category | 'uncategorised'): string {
  return `category:${category}`
}

/** Lights each key (a transaction id, or a `categoryKey`) for `ms`. */
export function highlight(keys: Iterable<string>, ms = HIGHLIGHT_MS): void {
  let added = false
  for (const key of keys) {
    const previous = timers.get(key)
    if (previous === undefined) added = true
    else clearTimeout(previous)
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key)
        emit()
      }, ms),
    )
  }
  if (added) emit()
}

export function isHighlighted(key: string): boolean {
  return timers.has(key)
}

/** Turns every highlight off at once (tests, and a data reset). */
export function clearHighlights(): void {
  if (timers.size === 0) return
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  emit()
}

/** True while `key` is lit. */
export function useHighlighted(key: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => timers.has(key),
    () => false,
  )
}
