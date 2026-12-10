import type { ReactNode } from 'react'
import { AppMenu } from './AppMenu'
import { LedgerMark } from './icons'
import { MonthPicker } from './MonthPicker'

export function Header({
  months,
  month,
  onMonthChange,
  onReset,
  account,
}: {
  months: readonly string[]
  month: string | undefined
  onMonthChange: (month: string) => void
  onReset: () => void
  /**
   * The account chip (balance, add money). Rendered at the header's right,
   * before the menu; nothing is drawn when it is absent.
   */
  account?: ReactNode
}) {
  return (
    <header className="topbar">
      <div className="brand">
        <LedgerMark />
        <h1 className="brand-name">Spending</h1>
      </div>
      {month !== undefined && (
        <MonthPicker months={months} month={month} onChange={onMonthChange} />
      )}
      <div className="topbar-end">
        {account != null && <div className="account-slot">{account}</div>}
        <AppMenu onReset={onReset} />
      </div>
    </header>
  )
}
