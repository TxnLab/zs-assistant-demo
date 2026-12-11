import { useId, useState } from 'react'
import type { KeyboardEvent } from 'react'

import type { AssistantModel } from '../../zs'
import { rateLabel, rateShort } from './format'

/** The question box's id, so focus can be sent back to it. */
export const COMPOSER_ID = 'assistant-question'

export function Composer({
  busy,
  held = false,
  models,
  modelId,
  web,
  onSend,
  onStop,
  onModel,
  onWeb,
}: {
  busy: boolean
  /** Every ticket slot is held: a question could not open (see SlotsNotice). */
  held?: boolean
  models: readonly AssistantModel[]
  modelId: string | null
  web: boolean
  onSend: (question: string) => void
  onStop: () => void
  onModel: (id: string) => void
  onWeb: (on: boolean) => void
}) {
  const [text, setText] = useState('')
  const ids = useId()
  const canSend = !busy && !held && text.trim() !== ''
  const model = models.find((m) => m.id === modelId)

  function send() {
    if (!canSend) return
    onSend(text)
    setText('')
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an input method is composing picks a candidate; it must
    // not send half a word. Safari reports that keydown as keyCode 229.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      <label className="sr-only" htmlFor={COMPOSER_ID}>
        Ask the assistant
      </label>
      <div className="composer-box">
        <textarea
          id={COMPOSER_ID}
          rows={2}
          placeholder="Ask about your spending…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {busy ? (
          <button
            type="button"
            className="button composer-send"
            onClick={onStop}
          >
            <span className="stop-square" aria-hidden="true" />
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="button button--primary composer-send"
            disabled={!canSend}
          >
            Send
          </button>
        )}
      </div>

      <div className="composer-options">
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={web}
            aria-describedby={`${ids}-web`}
            onChange={(e) => onWeb(e.target.checked)}
          />
          <span className="switch-track" aria-hidden="true" />
          Web search
        </label>
        <span className="select select--small">
          <label className="sr-only" htmlFor={`${ids}-model`}>
            Model (rates per million tokens, in/out)
          </label>
          <select
            id={`${ids}-model`}
            value={modelId ?? ''}
            title={model ? rateLabel(model) : undefined}
            onChange={(e) => onModel(e.target.value)}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} · {rateShort(m)}
              </option>
            ))}
          </select>
        </span>
      </div>
      <p className="composer-hint" id={`${ids}-web`}>
        {web
          ? 'It can search the web. Each answer sets more aside while this is on.'
          : 'Web search lets it look things up online. Answers reserve more while it’s on.'}
      </p>
    </form>
  )
}
