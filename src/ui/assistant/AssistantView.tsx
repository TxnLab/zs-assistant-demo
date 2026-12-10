import type { ReactNode } from 'react'

import { ConnectForm } from './ConnectForm'
import { Composer } from './Composer'
import { Conversation } from './Conversation'
import {
  useChatState,
  usePendingApprovals,
  useSession,
  useSessionState,
} from './session-context'

/** Everything inside the assistant panel, for whichever state it is in. */
export function AssistantView() {
  const session = useSession()
  const state = useSessionState()

  // Ready, the conversation stays under the form: an answer waiting on an
  // approval must not disappear because the user went to add money.
  if (state.connect.open && state.phase !== 'ready') {
    return (
      <div className="assistant-scroll">
        <ConnectForm />
      </div>
    )
  }

  switch (state.phase) {
    case 'no-account':
      // `init` opens the form; this is the moment before it runs.
      return null
    case 'starting':
      return (
        <Notice role="status" title="Starting the assistant…">
          Connecting to ZeroSignal and finding which models are on offer. The
          first time can take a few seconds.
        </Notice>
      )
    case 'failed':
      return (
        <Notice role="alert" title="The assistant couldn’t start">
          <span>{state.error}</span>
          <button
            type="button"
            className="button"
            onClick={() => session.retry()}
          >
            Try again
          </button>
        </Notice>
      )
    case 'no-model':
      return (
        <Notice title="No model is available right now">
          <span>
            No node is serving a model this assistant can use (one that works
            with tools and is priced). Your account and its money are
            unaffected.
          </span>
          <button
            type="button"
            className="button"
            onClick={() => session.retry()}
          >
            Check again
          </button>
        </Notice>
      )
    case 'ready':
      return <ReadyView />
  }
}

function ReadyView() {
  const session = useSession()
  const state = useSessionState()
  const chat = useChatState()
  const approvals = usePendingApprovals()
  const send = (q: string) => state.chat?.send(q)
  // A closed account can't pay: the form above says so, and nothing here
  // invites a question that would only fail.
  const closed = state.balance.kind === 'closed'

  return (
    <>
      {state.notice && <p className="assistant-notice">{state.notice}</p>}
      {state.connect.open && (
        <div className="connect-over">
          <ConnectForm />
        </div>
      )}
      <Conversation
        chat={chat}
        approvals={approvals}
        onAsk={send}
        starters={!closed}
      />
      {!closed && (
        <Composer
          busy={chat.busy}
          models={state.models}
          modelId={state.modelId}
          web={state.web}
          onSend={send}
          onStop={() => state.chat?.stop()}
          onModel={(id) => session.setModel(id)}
          onWeb={(on) => session.setWeb(on)}
        />
      )}
    </>
  )
}

function Notice({
  title,
  role,
  children,
}: {
  title: string
  role?: 'status' | 'alert'
  children: ReactNode
}) {
  return (
    <div className="assistant-scroll">
      {/* Focusable from script only, for focus that had nowhere else to go
          (the connect form it replaced, say). */}
      <div className="assistant-notice-block" role={role} tabIndex={-1}>
        <p className="notice-title">{title}</p>
        <div className="notice-body">{children}</div>
      </div>
    </div>
  )
}

/** "New chat", for the panel's header; nothing to show without a conversation. */
export function NewChatButton() {
  const state = useSessionState()
  const chat = useChatState()
  if (
    state.phase !== 'ready' ||
    state.connect.open ||
    chat.turns.length === 0
  ) {
    return null
  }
  return (
    <button
      type="button"
      className="button button--quiet"
      onClick={() => state.chat?.clear()}
    >
      New chat
    </button>
  )
}
