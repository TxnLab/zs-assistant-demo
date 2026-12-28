import type { ReactNode } from 'react'

import { ConnectForm } from './ConnectForm'
import { Composer } from './Composer'
import { Conversation } from './Conversation'
import { formatClock } from './format'
import type { SlotReading } from './session'
import {
  useChatState,
  usePendingApprovals,
  useSession,
  useSessionState,
} from './session-context'

const NO_MODEL_TITLE = 'No model is available right now'
const NO_MODEL =
  'None of the operators you picked for this app is serving a model this assistant can use (one that works with tools). You can pick others in ZeroSignal → Settings → App accounts. The money you set aside is unaffected.'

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
    case 'not-connected':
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
        <Notice title={NO_MODEL_TITLE}>
          <span>{NO_MODEL}</span>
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
  // Switched off, the app can't pay: the form above says so, and nothing here
  // invites a question that would only fail.
  const off = state.balance.kind === 'off'
  // While this tab pays, its own tickets are among those open, so the
  // reading says nothing about earlier answers until it is done.
  const slots = state.paying ? null : state.slots
  // Every slot held: a question could not open, and would only fail.
  const held = slots !== null && slots.open >= slots.size
  // The user moved the app to operators that serve no model it can use.
  const noModel = state.models.length === 0
  const send = (q: string) => {
    if (!held && !noModel) state.chat?.send(q)
  }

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
        starters={!off && !noModel}
        startersDisabled={held}
      />
      {!off && slots && slots.open > 0 && <SlotsNotice slots={slots} />}
      {!off && noModel && (
        <div className="slots-notice" role="status">
          <p className="slots-notice-title">{NO_MODEL_TITLE}</p>
          <p>{NO_MODEL}</p>
          <button
            type="button"
            className="button"
            onClick={() => void session.refreshGrant()}
          >
            Check again
          </button>
        </div>
      )}
      {!off && !noModel && (
        <Composer
          busy={chat.busy}
          held={held}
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

/**
 * Says so when tickets of earlier answers still hold the grant's slots, and
 * why questions are refused when they hold them all. Such a ticket is one an answer cut off
 * before it was paid for (a reload, say) left open: it closes only when it
 * lapses, a time the node sets, or when the user ends it in ZeroSignal, the
 * one way left once its node has gone.
 */
function SlotsNotice({ slots }: { slots: SlotReading }) {
  if (slots.open < slots.size) {
    return (
      <p className="slots-line" role="status">
        An earlier answer was cut off before it could be paid for. This usually
        clears by itself in minutes. If it doesn’t, free it in ZeroSignal →
        Settings → App accounts.
      </p>
    )
  }
  const held =
    slots.size === 1
      ? 'it is held'
      : slots.size === 2
        ? 'both are held'
        : 'all are held'
  return (
    <div className="slots-notice" role="status">
      <p className="slots-notice-title">Questions are paused for now</p>
      <p>
        Earlier answers were cut off before they could be paid for. This app can
        have {slots.size} open at a time, and {held}
        {slots.freeAt === null
          ? '. This usually clears by itself in minutes. If it doesn’t, free them in ZeroSignal → Settings → App accounts.'
          : ` until about ${formatClock(slots.freeAt)}. This clears by itself.`}
      </p>
    </div>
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
