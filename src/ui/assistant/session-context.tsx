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

const NO_CHAT: ChatState = { turns: [], busy: false }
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
