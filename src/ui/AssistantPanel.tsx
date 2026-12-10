/**
 * Where the assistant lives. Wide screens dock it as a column beside the page;
 * below `NARROW_QUERY` it would squeeze the table, so it becomes a bottom
 * sheet the user opens with `<AssistantToggle>`.
 *
 * The `<aside>` is rendered once in both layouts and only restyled, so
 * whatever is inside it (a conversation, say) keeps its state when the sheet
 * closes or the window is resized across the breakpoint.
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import { ChatIcon, CloseIcon } from './icons'
import { useMediaQuery } from './use-media-query'

/** Keep in step with the breakpoint in styles.css. */
export const NARROW_QUERY = '(max-width: 899.98px)'

const TOGGLE_ID = 'assistant-toggle'
const PANEL_ID = 'assistant'

export interface AssistantPanelState {
  /** True below the breakpoint, where the panel is a sheet over the page. */
  isSheet: boolean
  /** Whether the sheet is open. Always false when docked. */
  isOpen: boolean
  /** Opens the sheet; a no-op when the panel is docked and already visible. */
  open: () => void
  close: () => void
}

const PanelContext = createContext<AssistantPanelState | null>(null)

export function AssistantPanelProvider({ children }: { children: ReactNode }) {
  const isSheet = useMediaQuery(NARROW_QUERY)
  const [wantsOpen, setWantsOpen] = useState(false)
  const isOpen = isSheet && wantsOpen

  const state = useMemo<AssistantPanelState>(
    () => ({
      isSheet,
      isOpen,
      open: () => setWantsOpen(true),
      close: () => {
        setWantsOpen(false)
        document.getElementById(TOGGLE_ID)?.focus()
      },
    }),
    [isSheet, isOpen],
  )

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') state.close()
    }
    document.addEventListener('keydown', onKeyDown)
    // The page behind a sheet must not scroll under the user's thumb.
    const root = document.documentElement
    const overflow = root.style.overflow
    root.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      root.style.overflow = overflow
    }
  }, [isOpen, state])

  return <PanelContext value={state}>{children}</PanelContext>
}

export function useAssistantPanel(): AssistantPanelState {
  const state = useContext(PanelContext)
  if (!state) {
    throw new Error('useAssistantPanel() needs an <AssistantPanelProvider>')
  }
  return state
}

/**
 * The control that opens the sheet. Renders nothing while docked.
 * `attention` counts what waits on the user inside (changes to approve), so
 * a closed sheet can't hide a question.
 */
export function AssistantToggle({ attention = 0 }: { attention?: number }) {
  const { isSheet, isOpen, open } = useAssistantPanel()
  if (!isSheet) return null
  return (
    <button
      type="button"
      id={TOGGLE_ID}
      className={`assistant-toggle${attention > 0 ? ' has-attention' : ''}`}
      aria-expanded={isOpen}
      aria-controls={PANEL_ID}
      onClick={open}
    >
      <ChatIcon />
      Assistant
      {attention > 0 && ' '}
      {attention > 0 && (
        <span className="toggle-badge">
          {attention}{' '}
          <span className="sr-only">
            {attention === 1 ? 'change' : 'changes'} waiting for your approval
          </span>
        </span>
      )}
    </button>
  )
}

/** The panel itself. Its children are the assistant. */
export function AssistantPanel({
  title = 'Assistant',
  actions,
  children,
}: {
  title?: string
  /** Controls beside the title, such as "New chat". */
  actions?: ReactNode
  children: ReactNode
}) {
  const { isSheet, isOpen, close } = useAssistantPanel()
  const hidden = isSheet && !isOpen
  const closeRef = useRef<HTMLButtonElement>(null)

  // Focus moves into the sheet as it opens; `close()` hands it back to the toggle.
  useEffect(() => {
    if (isOpen) closeRef.current?.focus()
  }, [isOpen])

  return (
    <>
      {isOpen && (
        <div
          className="assistant-backdrop"
          aria-hidden="true"
          onClick={close}
        />
      )}
      <aside
        id={PANEL_ID}
        className="assistant"
        data-layout={isSheet ? 'sheet' : 'docked'}
        data-open={isOpen || undefined}
        role={isOpen ? 'dialog' : undefined}
        aria-modal={isOpen || undefined}
        aria-labelledby="assistant-title"
        // A closed sheet stays mounted (see above) but must be unreachable.
        inert={hidden}
      >
        <div className="assistant-head">
          <h2 className="assistant-title" id="assistant-title">
            {title}
          </h2>
          <div className="assistant-actions">
            {actions}
            {isSheet && (
              <button
                type="button"
                className="icon-button"
                aria-label="Close assistant"
                ref={closeRef}
                onClick={close}
              >
                <CloseIcon />
              </button>
            )}
          </div>
        </div>
        <div className="assistant-body">{children}</div>
      </aside>
    </>
  )
}
