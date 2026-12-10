import { useEffect, useMemo, useRef, useState } from 'react'
import type { ToolDeps } from './assistant'
import { monthsWithData } from './data'
import type { Store } from './data'
import { AccountChip } from './ui/assistant/AccountChip'
import { AssistantView, NewChatButton } from './ui/assistant/AssistantView'
import { ApprovalAnnouncer } from './ui/assistant/Conversation'
import type { SessionDeps } from './ui/assistant/session'
import {
  SessionProvider,
  useAssistantSessionLifecycle,
  usePendingApprovals,
} from './ui/assistant/session-context'
import {
  AssistantPanel,
  AssistantPanelProvider,
  AssistantToggle,
  useAssistantPanel,
} from './ui/AssistantPanel'
import { CategoryList } from './ui/CategoryList'
import { NO_FILTER, revealTransactions } from './ui/filter'
import type { TableFilter } from './ui/filter'
import { Header } from './ui/Header'
import { categoryKey, clearHighlights, highlight } from './ui/highlight'
import { MonthSummary } from './ui/MonthSummary'
import { StoreProvider, useSpendingData, useStore } from './ui/store-context'
import { TransactionTable } from './ui/TransactionTable'

const realNow = () => new Date()

/** What the assistant changed, lit up on the page so the eye finds it. */
const showChange: ToolDeps['onChanged'] = ({ transactionIds, categories }) =>
  highlight([...(transactionIds ?? []), ...(categories ?? []).map(categoryKey)])

export function App({
  store,
  now = realNow,
  assistantDeps,
}: {
  /** The app's one store; the assistant's tools get the same instance. */
  store: Store
  /** Today, for "so far this month". Tests pass a fixed day. */
  now?: () => Date
  /** The SDK calls the assistant makes; tests pass fakes. */
  assistantDeps?: SessionDeps
}) {
  return (
    <StoreProvider store={store}>
      <AssistantPanelProvider>
        <Spending now={now} assistantDeps={assistantDeps} />
      </AssistantPanelProvider>
    </StoreProvider>
  )
}

function Spending({
  now,
  assistantDeps,
}: {
  now: () => Date
  assistantDeps?: SessionDeps
}) {
  const store = useStore()
  const data = useSpendingData()
  const { isOpen: sheetOpen } = useAssistantPanel()
  const months = useMemo(() => monthsWithData(data), [data])
  const [picked, setPicked] = useState<string | null>(null)
  // Opens on the newest month, and falls back to it if the picked month
  // disappears (a reset on another day).
  const month = picked !== null && months.includes(picked) ? picked : months[0]
  const [filter, setFilter] = useState<TableFilter>(NO_FILTER)

  // The assistant is told about the month on screen when a question is
  // sent, so it reads this ref then, not the month it was created with.
  const monthOnScreen = useRef(month)
  useEffect(() => {
    monthOnScreen.current = month
  }, [month])
  const session = useAssistantSessionLifecycle({
    store,
    month: () => monthOnScreen.current ?? '',
    onChanged: showChange,
    deps: assistantDeps,
  })

  const showOnly = (next: TableFilter) => {
    setFilter(next)
    revealTransactions()
  }

  return (
    <SessionProvider session={session}>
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
              // Ids are positions in the seed, so after a reset a card still
              // open could name other rows, and the conversation is about
              // data that is gone. Clearing ends it, and any card with it.
              session.get().chat?.clear()
              clearHighlights()
              store.reset()
            }}
            account={<AccountChip />}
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
        <AssistantPanel actions={<NewChatButton />}>
          <AssistantView />
        </AssistantPanel>
        <Toggle />
        <ApprovalAnnouncer />
      </div>
    </SessionProvider>
  )
}

function Toggle() {
  return <AssistantToggle attention={usePendingApprovals().length} />
}
