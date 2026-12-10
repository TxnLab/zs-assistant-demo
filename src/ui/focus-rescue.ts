/**
 * When the element that has focus inside `root` is removed (a card that was
 * answered, a button that only shows in some states), the browser drops
 * focus to `<body>`, and a keyboard or screen-reader user is thrown back to
 * the top of the page. This puts it on `pick()` instead.
 *
 * Only a removal counts: focus the user moves elsewhere, or out of the page,
 * is left where they put it.
 *
 * Returns the function that stops watching.
 */
export function keepFocusIn(
  root: HTMLElement,
  pick: () => HTMLElement | null,
): () => void {
  // The element inside `root` that last had focus, while focus is still
  // ours to look after.
  let holder: Element | null = null

  const onFocusIn = (e: FocusEvent) => {
    holder = e.target as Element
  }
  const onFocusOut = (e: FocusEvent) => {
    // A move within the root has named the new holder by now (focusin). A
    // move out, or a blur to nothing, leaves the element in the page; a
    // removal (in browsers that fire focusout for one) does not.
    const left = e.target as Element
    queueMicrotask(() => {
      if (holder === left && left.isConnected) holder = null
    })
  }
  const observer = new MutationObserver(() => {
    if (!holder || holder.isConnected) return
    holder = null
    const active = document.activeElement
    if (!active || active === document.body) pick()?.focus()
  })

  root.addEventListener('focusin', onFocusIn)
  root.addEventListener('focusout', onFocusOut)
  observer.observe(root, { childList: true, subtree: true })
  return () => {
    root.removeEventListener('focusin', onFocusIn)
    root.removeEventListener('focusout', onFocusOut)
    observer.disconnect()
  }
}

const CONTROLS =
  'textarea, input, select, button:not([disabled]), a[href], [tabindex="-1"]'

/** The first control in `root`, else its first element made focusable by script. */
export function firstControl(root: ParentNode | null): HTMLElement | null {
  if (!root) return null
  const controls = [...root.querySelectorAll<HTMLElement>(CONTROLS)]
  return (
    controls.find((el) => el.getAttribute('tabindex') !== '-1') ??
    controls[0] ??
    null
  )
}
