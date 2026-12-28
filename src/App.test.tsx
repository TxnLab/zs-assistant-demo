import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from './App'
import { createStore, searchTransactions } from './data'
import type { Store } from './data'
import { realDeps } from './ui/assistant/session'
import type { SessionDeps } from './ui/assistant/session'
import { categoryKey, clearHighlights, highlight } from './ui/highlight'

// A fixed today, so the twelve seeded months are 2026-01 .. 2026-12 and the
// newest one is under way (ten days in).
const today = () => new Date(2026, 11, 10)

// No saved grant: the assistant shows its connect form and never reaches the
// network. Its own tests are in src/ui/assistant.
const noGrant: SessionDeps = { ...realDeps, loadGrant: () => null }

function setup() {
  const store = createStore({ storage: undefined, now: today })
  const user = userEvent.setup()
  render(<App store={store} now={today} assistantDeps={noGrant} />)
  return { store, user }
}

const monthSelect = () => screen.getByRole('combobox', { name: 'Month' })
const table = () => screen.getByRole('table')
const bodyRows = () => within(table()).getAllByRole('row').slice(1)
const count = () => document.querySelector('.count')!.textContent
const categoryItem = (name: string) =>
  screen.getByRole('button', { name: new RegExp(`^${name},`) }).closest('li')!

function rowFor(merchant: string) {
  return screen.getByText(merchant, { selector: '.merchant' }).closest('tr')!
}

function monthRows(store: Store, month: string) {
  return searchTransactions(store.get(), {
    from: `${month}-01`,
    to: `${month}-31`,
  })
}

afterEach(() => {
  clearHighlights()
})

describe('month switching', () => {
  it('opens on the newest month', () => {
    const { store } = setup()
    expect(monthSelect()).toHaveValue('2026-12')
    expect(bodyRows()).toHaveLength(monthRows(store, '2026-12').matched)
    expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled()
    expect(
      screen.getByRole('heading', { name: 'Spent in December so far' }),
    ).toBeInTheDocument()
  })

  it('steps back and forward a month', async () => {
    const { store, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(monthSelect()).toHaveValue('2026-11')
    expect(bodyRows()).toHaveLength(monthRows(store, '2026-11').matched)
    expect(
      screen.getByRole('heading', { name: 'Spent in November' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    expect(monthSelect()).toHaveValue('2026-12')
  })

  it('jumps to any month with data', async () => {
    const { user } = setup()
    await user.selectOptions(monthSelect(), '2026-08')
    expect(rowFor('HYATT REGENCY CHICAGO')).toBeInTheDocument()
    await user.selectOptions(monthSelect(), '2026-01')
    expect(
      screen.getByRole('button', { name: 'Previous month' }),
    ).toBeDisabled()
  })

  it('compares an unfinished month with the same days of the last one', () => {
    setup()
    expect(screen.getByText(/than Nov 1–10/)).toBeInTheDocument()
  })

  it('notes a double charge and can show it', async () => {
    const { user } = setup()
    await user.selectOptions(monthSelect(), '2026-11')
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent('Possible double charge')
    expect(note).toHaveTextContent('DD *DOORDASH')
    await user.click(within(note).getByRole('button', { name: 'Show' }))
    expect(screen.getByRole('searchbox')).toHaveValue('DD *DOORDASH')
    for (const row of bodyRows()) expect(row).toHaveTextContent('DD *DOORDASH')
  })
})

describe('filters', () => {
  it('filters by text, and says when nothing matches', async () => {
    const { user } = setup()
    await user.type(screen.getByRole('searchbox'), 'netflix')
    expect(bodyRows()).toHaveLength(1)
    expect(bodyRows()[0]).toHaveTextContent('NETFLIX.COM')
    expect(count()).toMatch(/^1 of \d+ · \$17\.99$/)

    await user.type(screen.getByRole('searchbox'), 'zzz')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(
      screen.getByText('Nothing in December 2026 matches these filters.'),
    ).toBeInTheDocument()

    // Two "Clear filters" buttons now: the toolbar's and the empty state's.
    await user.click(
      screen.getAllByRole('button', { name: 'Clear filters' })[1],
    )
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(
      screen.queryByRole('button', { name: 'Clear filters' }),
    ).not.toBeInTheDocument()
  })

  it('filters by category, including Uncategorised', async () => {
    const { store, user } = setup()
    const select = screen.getByRole('combobox', { name: 'Category' })
    await user.selectOptions(select, 'Subscriptions')
    const subs = searchTransactions(store.get(), {
      from: '2026-12-01',
      to: '2026-12-31',
      category: 'Subscriptions',
    })
    expect(bodyRows()).toHaveLength(subs.matched)
    await user.selectOptions(select, 'uncategorised')
    expect(bodyRows()).toHaveLength(7)
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(select).toHaveValue('')
  })

  it('the uncategorised shortcut filters to them, and toggles off', async () => {
    const { user } = setup()
    const shortcut = screen.getByRole('button', {
      name: /7 Uncategorised transactions/,
    })
    await user.click(shortcut)
    expect(shortcut).toHaveAttribute('aria-pressed', 'true')
    expect(bodyRows()).toHaveLength(7)
    for (const row of bodyRows()) {
      expect(within(row).getByRole('combobox')).toHaveValue('')
    }
    await user.click(shortcut)
    expect(shortcut).toHaveAttribute('aria-pressed', 'false')
    expect(bodyRows().length).toBeGreaterThan(7)
  })

  it('activating a category filters the table to it', async () => {
    const { user } = setup()
    const housing = screen.getByRole('button', { name: /^Housing,/ })
    await user.click(housing)
    expect(housing).toHaveAttribute('aria-pressed', 'true')
    expect(bodyRows()).toHaveLength(1)
    expect(bodyRows()[0]).toHaveTextContent('PARKVIEW APARTMENTS RENT')
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveValue(
      'Housing',
    )
  })
})

describe('editing by hand', () => {
  it('filing a row updates the row, the counts and the totals', async () => {
    const { store, user } = setup()
    const before = within(categoryItem('Health')).getByText(/^\$/).textContent
    const select = within(rowFor('SQ *MERIDIAN BARBERS')).getByRole('combobox')
    await user.selectOptions(select, 'Health')

    const row = store
      .get()
      .transactions.find((t) => t.merchant === 'SQ *MERIDIAN BARBERS')
    expect(row?.category).toBe('Health')
    expect(select).toHaveValue('Health')
    expect(
      screen.getByRole('button', { name: /6 Uncategorised transactions/ }),
    ).toBeInTheDocument()
    const after = within(categoryItem('Health')).getByText(/^\$/).textContent
    const dollars = (s: string | null) => Number(s!.replace(/[$,]/g, ''))
    expect(dollars(after) - dollars(before)).toBeCloseTo(42)
  })

  it('choosing Uncategorised un-files a row', async () => {
    const { store, user } = setup()
    const select = within(rowFor('NETFLIX.COM')).getByRole('combobox')
    await user.selectOptions(select, '')
    expect(
      store
        .get()
        .transactions.find(
          (t) => t.merchant === 'NETFLIX.COM' && t.date.startsWith('2026-12'),
        )?.category,
    ).toBeNull()
  })

  it('sets, changes and removes a budget', async () => {
    const { store, user } = setup()
    const budget = () =>
      store.get().budgets.find((b) => b.category === 'Dining')?.monthlyCents

    await user.click(screen.getByRole('button', { name: 'Edit Dining budget' }))
    const input = screen.getByRole('textbox', {
      name: 'Monthly budget for Dining',
    })
    expect(input).toHaveValue('330')
    expect(input).toHaveFocus()
    await user.clear(input)
    await user.type(input, '1,250.5{Enter}')
    expect(budget()).toBe(125050)
    expect(within(categoryItem('Dining')).getByText(/left of \$1,250\.50/))
    // Focus returns to the control that opened the editor.
    expect(
      screen.getByRole('button', { name: 'Edit Dining budget' }),
    ).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Edit Dining budget' }))
    await user.click(screen.getByRole('button', { name: 'Remove budget' }))
    expect(budget()).toBeUndefined()
    expect(
      screen.getByRole('button', { name: 'Set a Dining budget' }),
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Set a Dining budget' }),
    )
    await user.type(
      screen.getByRole('textbox', { name: 'Monthly budget for Dining' }),
      '5',
    )
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(budget()).toBe(500)
  })

  it('rejects a budget that is not a dollar amount', async () => {
    const { store, user } = setup()
    const before = store.get()
    await user.click(screen.getByRole('button', { name: 'Edit Dining budget' }))
    const input = screen.getByRole('textbox', {
      name: 'Monthly budget for Dining',
    })
    for (const bad of ['-5', '12.345', 'abc', '']) {
      await user.clear(input)
      if (bad) await user.type(input, bad)
      await user.click(screen.getByRole('button', { name: 'Save' }))
      expect(screen.getByRole('alert')).toBeInTheDocument()
      expect(input).toHaveAttribute('aria-invalid', 'true')
    }
    expect(store.get()).toBe(before)
    await user.keyboard('{Escape}')
    expect(
      screen.queryByRole('textbox', { name: 'Monthly budget for Dining' }),
    ).not.toBeInTheDocument()
  })

  it('marks a category over budget in words, not only colour', async () => {
    const { store } = setup()
    act(() => store.setBudget('Housing', 100000))
    expect(categoryItem('Housing')).toHaveTextContent(
      'Over by $1,150.00 of $1,000.00',
    )
  })
})

describe('reset', () => {
  it('asks first, then puts the sample data back', async () => {
    const { store, user } = setup()
    const select = within(rowFor('SQ *MERIDIAN BARBERS')).getByRole('combobox')
    await user.selectOptions(select, 'Health')
    act(() => store.setBudget('Dining', null))

    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Reset sample data…' }))
    // Cancelling changes nothing.
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(select).toHaveValue('Health')

    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Reset sample data…' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Reset the sample data?',
    )
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(
      within(rowFor('SQ *MERIDIAN BARBERS')).getByRole('combobox'),
    ).toHaveValue('')
    expect(store.get().budgets.some((b) => b.category === 'Dining')).toBe(true)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus()
  })
})

describe('change highlight', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('lights the rows and categories it is given, then lets them go', () => {
    const { store } = setup()
    const rent = store
      .get()
      .transactions.find(
        (t) =>
          t.merchant === 'PARKVIEW APARTMENTS RENT' &&
          t.date.startsWith('2026-12'),
      )!
    act(() => highlight([rent.id, categoryKey('Dining')]))
    expect(rowFor('PARKVIEW APARTMENTS RENT')).toHaveClass('is-changed')
    expect(categoryItem('Dining')).toHaveClass('is-changed')
    expect(rowFor('NETFLIX.COM')).not.toHaveClass('is-changed')

    act(() => vi.advanceTimersByTime(5000))
    expect(rowFor('PARKVIEW APARTMENTS RENT')).not.toHaveClass('is-changed')
    expect(categoryItem('Dining')).not.toHaveClass('is-changed')
  })
})

describe('assistant panel', () => {
  afterEach(() => {
    // @ts-expect-error jsdom has no matchMedia; the narrow test adds one.
    delete window.matchMedia
  })

  it('is docked beside the page on a wide screen', () => {
    setup()
    const aside = screen.getByRole('complementary', { name: 'Assistant' })
    expect(
      within(aside).getByRole('heading', { name: 'Ask about your spending' }),
    ).toBeInTheDocument()
    expect(aside).not.toHaveAttribute('inert')
    expect(
      screen.queryByRole('button', { name: 'Assistant' }),
    ).not.toBeInTheDocument()
  })

  it('is a sheet the user opens and closes on a narrow screen', async () => {
    window.matchMedia = (query: string) =>
      ({
        matches: query.includes('max-width'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
    const { user } = setup()
    const toggle = screen.getByRole('button', { name: 'Assistant' })
    const aside = document.getElementById('assistant')!
    expect(aside).toHaveAttribute('inert')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(toggle)
    expect(aside).not.toHaveAttribute('inert')
    expect(screen.getByRole('dialog', { name: 'Assistant' })).toBe(aside)
    expect(
      screen.getByRole('button', { name: 'Close assistant' }),
    ).toHaveFocus()
    expect(document.querySelector('.page')).toHaveAttribute('inert')

    await user.keyboard('{Escape}')
    expect(aside).toHaveAttribute('inert')
    expect(document.querySelector('.page')).not.toHaveAttribute('inert')
    expect(toggle).toHaveFocus()
  })
})
