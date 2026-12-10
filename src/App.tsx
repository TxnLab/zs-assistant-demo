import { useMemo, useState } from 'react'
import { monthsWithData } from './data'
import type { Store } from './data'
import {
  AssistantPanel,
  AssistantPanelProvider,
  AssistantPlaceholder,
  AssistantToggle,
  useAssistantPanel,
} from './ui/AssistantPanel'
import { CategoryList } from './ui/CategoryList'
import { NO_FILTER, revealTransactions } from './ui/filter'
import type { TableFilter } from './ui/filter'
import { Header } from './ui/Header'
import { clearHighlights } from './ui/highlight'
import { MonthSummary } from './ui/MonthSummary'
import { StoreProvider, useSpendingData, useStore } from './ui/store-context'
import { TransactionTable } from './ui/TransactionTable'

const realNow = () => new Date()

export function App({
  store,
  now = realNow,
}: {
  /** The app's one store; the assistant's tools get the same instance. */
  store: Store
  /** Today, for "so far this month". Tests pass a fixed day. */
  now?: () => Date
}) {
  return (
    <StoreProvider store={store}>
      <AssistantPanelProvider>
        <Spending now={now} />
      </AssistantPanelProvider>
    </StoreProvider>
  )
}

function Spending({ now }: { now: () => Date }) {
  const store = useStore()
  const data = useSpendingData()
  const { isOpen: sheetOpen } = useAssistantPanel()
  const months = useMemo(() => monthsWithData(data), [data])
  const [picked, setPicked] = useState<string | null>(null)
  // Opens on the newest month, and falls back to it if the picked month
  // disappears (a reset on another day).
  const month = picked !== null && months.includes(picked) ? picked : months[0]
  const [filter, setFilter] = useState<TableFilter>(NO_FILTER)

  const showOnly = (next: TableFilter) => {
    setFilter(next)
    revealTransactions()
  }

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to spending
      </a>
      {/* While the assistant sheet is open, the page behind it is out of reach. */}
      <div className="page" inert={sheetOpen}>
        <Header
          months={months}
          month={month}
          onMonthChange={setPicked}
          onReset={() => {
            clearHighlights()
            store.reset()
          }}
          // Account chip slot: the follow-up passes `account={<AccountChip />}`.
        />
        <main className="main" id="main" tabIndex={-1}>
          {month === undefined ? (
            <p className="empty">No transactions yet.</p>
          ) : (
            <>
              <MonthSummary
                data={data}
                month={month}
                now={now()}
                uncategorisedActive={
                  filter.category === 'uncategorised' && filter.text === ''
                }
                onShowUncategorised={() =>
                  showOnly(
                    filter.category === 'uncategorised'
                      ? NO_FILTER
                      : { text: '', category: 'uncategorised' },
                  )
                }
                onShowMerchant={(merchant) =>
                  showOnly({ text: merchant, category: null })
                }
              />
              <div className="ledger">
                <CategoryList
                  data={data}
                  month={month}
                  selected={filter.category}
                  onSelect={(category) => showOnly({ ...filter, category })}
                />
                <TransactionTable
                  data={data}
                  month={month}
                  filter={filter}
                  onFilterChange={setFilter}
                />
              </div>
            </>
          )}
        </main>
      </div>
      <AssistantPanel>
        <AssistantPlaceholder />
      </AssistantPanel>
      <AssistantToggle />
    </div>
  )
}
