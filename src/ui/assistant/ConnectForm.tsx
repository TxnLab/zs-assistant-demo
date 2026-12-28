import { useId, useState } from 'react'

import { useSession, useSessionState } from './session-context'

/** The amount field's id, so the header's Connect can focus it. */
export const CONNECT_AMOUNT_ID = 'connect-amount'

function networkNote(network: string): string {
  return network === 'mainnet'
    ? 'The money is real: USDC on Algorand mainnet.'
    : `This build uses Algorand ${network}: test USDC, not real money.`
}

export function ConnectForm() {
  const session = useSession()
  const { connect, grant, balance } = useSessionState()
  const [amount, setAmount] = useState('0.50')
  const ids = useId()
  const canCancel = grant !== null && balance.kind !== 'off'
  const failed =
    connect.message !== null && !connect.busy && connect.message !== ''

  return (
    <form
      className="connect"
      aria-labelledby={`${ids}-title`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        // Synchronous on purpose: session.connect opens the ZeroSignal
        // window, which the browser allows only inside this event.
        session.connect(amount)
      }}
    >
      {connect.reason === 'first' && (
        <>
          <h3 className="connect-title" id={`${ids}-title`}>
            Ask about your spending
          </h3>
          <p>
            The assistant reads this page’s data through tools, and changes it
            only when you approve.
          </p>
          <p>
            Each answer is paid, a fraction of a cent at a time, from money you
            set aside for this app in ZeroSignal. There is no key to paste and
            nothing to sign up for here.
          </p>
        </>
      )}
      {connect.reason === 'add-money' && (
        <>
          <h3 className="connect-title" id={`${ids}-title`}>
            Add money
          </h3>
          <p>
            Set the balance you want this app to have. ZeroSignal shows what
            that takes from your account before you approve.
          </p>
        </>
      )}
      {connect.reason === 'off' && (
        <>
          <h3 className="connect-title" id={`${ids}-title`}>
            This app is switched off
          </h3>
          <p>
            It was switched off in ZeroSignal, so it can’t pay for answers.
            Connect again to set money aside for it.
          </p>
        </>
      )}

      <div className="connect-row">
        <label className="connect-label" htmlFor={CONNECT_AMOUNT_ID}>
          {connect.reason === 'add-money' ? 'Balance to have' : 'Start with'}
        </label>
        <span className="money-input money-input--large">
          <span aria-hidden="true">$</span>
          <input
            id={CONNECT_AMOUNT_ID}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            aria-invalid={failed && connect.message?.startsWith('Enter')}
            aria-describedby={`${ids}-status ${ids}-note`}
            onChange={(e) => setAmount(e.target.value)}
          />
        </span>
        <button
          type="submit"
          className="button button--primary button--large"
          // Not `disabled`: a disabled button drops focus to the page while
          // the ZeroSignal window is open. `connect` ignores a second press.
          aria-disabled={connect.busy}
        >
          {connect.reason === 'add-money' ? 'Add money' : 'Connect ZeroSignal'}
        </button>
      </div>

      <p className="connect-status" id={`${ids}-status`} role="status">
        {connect.message}
      </p>
      <p className="connect-note" id={`${ids}-note`}>
        {networkNote(grant?.network ?? session.network)} ZeroSignal opens in a
        new window; you pick who it can pay and approve the amount there.
      </p>
      {canCancel && (
        <button
          type="button"
          className="link-button"
          onClick={() => session.hideConnect()}
        >
          Cancel
        </button>
      )}
    </form>
  )
}
