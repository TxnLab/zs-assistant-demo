import { useEffect, useId, useRef, useState } from 'react'

import { useAssistantPanel } from '../AssistantPanel'
import { CONNECT_AMOUNT_ID } from './ConnectForm'
import { formatBalance, formatExactBalance, shortAddress } from './format'
import type { Balance } from './session'
import { useSession, useSessionState } from './session-context'

function balanceText(b: Balance): string {
  switch (b.kind) {
    case 'ok':
      return formatBalance(b.micro)
    case 'closed':
      return 'Closed'
    case 'error':
      return 'Balance?'
    default:
      return '…'
  }
}

/** Brings the connect form into view: the sheet opens on a narrow screen. */
function useRevealConnect() {
  const panel = useAssistantPanel()
  return () => {
    panel.open()
    // After the panel has rendered the form (and, on a narrow screen, after
    // the sheet has moved focus to its close button).
    requestAnimationFrame(() =>
      document.getElementById(CONNECT_AMOUNT_ID)?.focus(),
    )
  }
}

/** The header's account slot: the balance and a small menu, or Connect. */
export function AccountChip() {
  const state = useSessionState()
  const reveal = useRevealConnect()
  const connectRef = useRef<HTMLButtonElement>(null)
  // Set by Forget, whose button goes away with the menu: focus goes to the
  // Connect button that takes its place, not to the page.
  const forgot = useRef(false)

  useEffect(() => {
    if (state.account || !forgot.current) return
    forgot.current = false
    connectRef.current?.focus()
  }, [state.account])

  if (!state.account) {
    return (
      <button
        ref={connectRef}
        type="button"
        className="chip chip--quiet"
        onClick={reveal}
      >
        Connect
      </button>
    )
  }
  return <AccountMenu onForget={() => (forgot.current = true)} />
}

type View = 'closed' | 'menu' | 'forget'

function AccountMenu({ onForget }: { onForget: () => void }) {
  const session = useSession()
  const { account, balance } = useSessionState()
  const reveal = useRevealConnect()
  const [view, setView] = useState<View>('closed')
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const ids = useId()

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

  if (!account) return null
  const text = balanceText(balance)

  return (
    <div className="menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`chip${balance.kind === 'closed' ? ' chip--closed' : ''}`}
        aria-expanded={view !== 'closed'}
        aria-controls={`${ids}-panel`}
        aria-label={`App account, balance ${text}`}
        onClick={() => setView(view === 'closed' ? 'menu' : 'closed')}
      >
        <span className="chip-dot" aria-hidden="true" />
        <span className="num">{text}</span>
      </button>
      {view !== 'closed' && (
        <div className="menu-panel account-panel" id={`${ids}-panel`}>
          {view === 'menu' ? (
            <>
              <div className="account-summary">
                <p className="account-label">App account</p>
                <p className="account-balance num">
                  {balance.kind === 'ok'
                    ? formatBalance(balance.micro)
                    : balance.kind === 'closed'
                      ? 'Closed'
                      : balance.kind === 'error'
                        ? 'Couldn’t read the balance'
                        : 'Reading…'}
                </p>
                <p className="account-address" title={account.address}>
                  {shortAddress(account.address)}
                </p>
                {/* Exact, as the chip's cents can't be set beside an answer
                    that cost a fraction of one. */}
                {balance.kind === 'ok' && (
                  <p className="account-exact num">
                    {formatExactBalance(balance.micro)}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="menu-item"
                autoFocus
                onClick={() => {
                  setView('closed')
                  session.showConnect('add-money')
                  reveal()
                }}
              >
                Add money
              </button>
              <button
                type="button"
                className="menu-item menu-item--danger"
                onClick={() => setView('forget')}
              >
                Forget this account…
              </button>
            </>
          ) : (
            <div
              className="menu-confirm"
              role="alertdialog"
              aria-labelledby={`${ids}-title`}
              aria-describedby={`${ids}-desc`}
            >
              <p className="menu-confirm-title" id={`${ids}-title`}>
                Forget this app’s account on this device?
              </p>
              <p className="menu-confirm-desc" id={`${ids}-desc`}>
                The money stays in the account. Connect again to use it, or
                switch the app off in ZeroSignal → Settings → App accounts to
                get it back.
              </p>
              <div className="menu-confirm-actions">
                <button
                  type="button"
                  className="button"
                  autoFocus
                  onClick={() => {
                    setView('closed')
                    buttonRef.current?.focus()
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button button--danger"
                  onClick={() => {
                    setView('closed')
                    onForget()
                    void session.forget()
                  }}
                >
                  Forget
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
