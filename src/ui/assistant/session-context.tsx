import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react'
import type { ReactNode } from 'react'

import type { ChatState, PendingApproval } from '../../assistant'
import { createAssistantSession } from './session'
import type { AssistantSession, SessionOptions, SessionState } from './session'

const SessionContext = createContext<AssistantSession | null>(null)

/**
 * Makes the page's one session and runs its lifecycle with the component:
 * started on mount, stopped on unmount, and the client closed when the page
 * unloads. The options are read once.
 */
export function useAssistantSessionLifecycle(
  opts: SessionOptions,
): AssistantSession {
  const [session] = useState(() => createAssistantSession(opts))
  useEffect(() => {
    session.init()
    // `pagehide` also fires for a page going into the back/forward cache
    // (`persisted`), which may come back with Back. That page keeps its
    // client and conversation as they are: closing the client there would
    // leave the chat sending through a closed one after Back, and starting
    // a new one on `pageshow` would leave a moment in which it still could.
    const onPageHide = (e: PageTransitionEvent) => {
      if (!e.persisted) session.closeNow()
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      void session.dispose()
    }
  }, [session])

  const paying = useSyncExternalStore(
    session.subscribe,
    () => session.get().paying,
  )
  useEffect(() => {
    if (!paying) return
    // A reload or a closed tab while an answer is being paid for leaves its
    // ticket unpaid: the node then posts its claim alone, and the ticket
    // holds one of the account's two slots until it lapses, which can be up
    // to an hour. So the browser asks first, but only then: a page with a
    // `beforeunload` handler is kept out of the back/forward cache, and a
    // prompt on every leave would be a nag.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      // Older browsers ask only when this is set to a non-empty string; none
      // shows it.
      e.returnValue = 'An answer is still being paid for.'
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [paying])
  return session
}

export function SessionProvider({
  session,
  children,
}: {
  session: AssistantSession
  children: ReactNode
}) {
  return <SessionContext value={session}>{children}</SessionContext>
}

export function useSession(): AssistantSession {
  const session = useContext(SessionContext)
  if (!session) throw new Error('useSession() needs a <SessionProvider>')
  return session
}

export function useSessionState(): SessionState {
  const session = useSession()
  return useSyncExternalStore(session.subscribe, session.get)
}

const NO_CHAT: ChatState = { turns: [], busy: false, paying: false }
const noop = () => () => {}

/** The conversation, or an empty one before the chat exists. */
export function useChatState(): ChatState {
  const { chat } = useSessionState()
  return useSyncExternalStore(
    chat ? chat.subscribe : noop,
    chat ? chat.get : () => NO_CHAT,
  )
}

/** Changes the assistant is waiting for the user to approve. */
export function usePendingApprovals(): readonly PendingApproval[] {
  const { approvals } = useSession()
  return useSyncExternalStore(approvals.subscribe, approvals.get)
}
