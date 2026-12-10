import { useEffect, useId, useRef, useState } from 'react'
import { MoreIcon, ResetIcon } from './icons'

type View = 'closed' | 'menu' | 'confirm'

/**
 * The header's overflow menu. A disclosure (button + panel of buttons) rather
 * than an ARIA `menu`, which would promise arrow-key navigation for one item.
 */
export function AppMenu({ onReset }: { onReset: () => void }) {
  const [view, setView] = useState<View>('closed')
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()

  function close(returnFocus: boolean) {
    setView('closed')
    if (returnFocus) buttonRef.current?.focus()
  }

  useEffect(() => {
    if (view === 'closed') return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setView('closed')
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setView('closed')
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [view])

  return (
    <div className="menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="icon-button"
        aria-label="More"
        aria-expanded={view !== 'closed'}
        aria-controls={panelId}
        onClick={() => setView(view === 'closed' ? 'menu' : 'closed')}
      >
        <MoreIcon />
      </button>
      {view !== 'closed' && (
        <div className="menu-panel" id={panelId}>
          {view === 'menu' ? (
            <button
              type="button"
              className="menu-item"
              autoFocus
              onClick={() => setView('confirm')}
            >
              <ResetIcon />
              Reset sample data…
            </button>
          ) : (
            <div
              className="menu-confirm"
              role="alertdialog"
              aria-labelledby={`${panelId}-title`}
              aria-describedby={`${panelId}-desc`}
            >
              <p className="menu-confirm-title" id={`${panelId}-title`}>
                Reset the sample data?
              </p>
              <p className="menu-confirm-desc" id={`${panelId}-desc`}>
                Every category and budget change is undone. This can’t be taken
                back.
              </p>
              <div className="menu-confirm-actions">
                <button
                  type="button"
                  className="button"
                  autoFocus
                  onClick={() => close(true)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button button--danger"
                  onClick={() => {
                    onReset()
                    close(true)
                  }}
                >
                  Reset
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
