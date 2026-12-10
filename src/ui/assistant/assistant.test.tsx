import type { Client } from '@txnlab/zerosignal'
import type { ConnectResult } from '@txnlab/zerosignal/connect'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { App } from '../../App'
import { createChat } from '../../assistant'
import { createStore, searchTransactions } from '../../data'
import type { AppAccount, AssistantModel, ToolAnswer } from '../../zs'
import type { askWithTools } from '../../zs'
import { clearHighlights, isHighlighted } from '../highlight'
import { STARTERS } from './Conversation'
import type { SessionDeps } from './session'

const today = () => new Date(2026, 11, 10)

const ADDRESS = 'Q7ZK2N4XWLRV5HMEJ3TCYBUPDA6FG2SQ5NK7WXR4L2M3VH6PJCYTEU4MBA'
const account: AppAccount = {
  network: 'mainnet',
  address: ADDRESS,
  generation: 1,
  seed: new Uint8Array(32),
}

const models: AssistantModel[] = [
  {
    id: 'model-a',
    members: ['model-a'],
    inputUsdPer1m: 0.1,
    outputUsdPer1m: 0.4,
    contextWindow: 128_000,
    maxOutputTokens: 8_000,
    reasoning: false,
  },
  {
    id: 'model-b',
    members: ['model-b'],
    inputUsdPer1m: 0.2,
    outputUsdPer1m: 0.5,
    contextWindow: 128_000,
    maxOutputTokens: 8_000,
    reasoning: true,
  },
]

function approved(address = ADDRESS): ConnectResult {
  return {
    kind: 'approved',
    network: 'mainnet',
    address,
    generation: 1,
    seed: new Uint8Array(32),
  } as unknown as ConnectResult
}

function answer(over: Partial<ToolAnswer> = {}): ToolAnswer {
  return {
    text: 'Groceries, mostly.',
    citations: [],
    activity: [],
    lookups: [],
    cost: 2140,
    tokens: { input: 14_212, output: 388, reasoning: 0 },
    ended: 'answered',
    truncated: false,
    empty: false,
    error: null,
    settled: Promise.resolve(),
    ...over,
  }
}

type AskOptions = Parameters<typeof askWithTools>[1]

/** An `ask` the test answers by hand: each call waits for `resolve`. */
function controlledAsk() {
  const calls: { opts: AskOptions; resolve: (a: ToolAnswer) => void }[] = []
  const ask = ((_client: Client, opts: AskOptions) =>
    new Promise<ToolAnswer>((resolve) => {
      calls.push({ opts, resolve })
    })) as typeof askWithTools
  return { ask, calls }
}

function setup(over: Partial<SessionDeps> = {}) {
  const store = createStore({ storage: undefined, now: today })
  const { ask, calls } = controlledAsk()
  const client = { close: vi.fn(async () => {}) } as unknown as Client
  const deps: SessionDeps = {
    network: 'mainnet',
    openConnect: vi.fn(() => new Promise<ConnectResult>(() => {})),
    toAppAccount: (r) => ({
      network: r.network,
      address: r.address,
      generation: r.generation,
      seed: r.seed,
    }),
    loadAccount: vi.fn(() => account),
    saveAccount: vi.fn(() => true),
    forgetAccount: vi.fn(),
    startClient: vi.fn(async () => client),
    stopClient: vi.fn(async () => {}),
    loadModels: vi.fn(async () => ({ choices: models, default: models[0] })),
    readBalance: vi.fn(async () => 4_213_870n),
    createChat: vi.fn((d) => createChat({ ...d, ask })),
    ...over,
  }
  const user = userEvent.setup()
  render(<App store={store} now={today} assistantDeps={deps} />)
  return { store, deps, calls, user, client }
}

const ready = () => screen.findByRole('button', { name: STARTERS[0] })
const question = () =>
  screen.getByRole('textbox', { name: 'Ask the assistant' })

async function ask(user: ReturnType<typeof userEvent.setup>, q: string) {
  await user.type(question(), `${q}{Enter}`)
}

afterEach(() => {
  clearHighlights()
  // @ts-expect-error jsdom has no matchMedia; one test adds it.
  delete window.matchMedia
})

describe('connecting', () => {
  it('explains itself and checks the amount before opening ZeroSignal', async () => {
    const { deps } = setup({ loadAccount: vi.fn(() => null) })
    expect(
      screen.getByRole('heading', { name: 'Ask about your spending' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/USDC on Algorand mainnet/)).toBeInTheDocument()
    const amount = screen.getByRole('textbox', { name: 'Start with' })
    expect(amount).toHaveValue('0.50')

    fireEvent.change(amount, { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect ZeroSignal' }))
    expect(screen.getByRole('status')).toHaveTextContent(
      'Enter an amount in dollars, like 0.50.',
    )
    fireEvent.change(amount, { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect ZeroSignal' }))
    expect(screen.getByRole('status')).toHaveTextContent(
      'Enter an amount above zero.',
    )
    expect(deps.openConnect).not.toHaveBeenCalled()
  })

  it('opens ZeroSignal inside the click, before anything is awaited', () => {
    const { deps } = setup({ loadAccount: vi.fn(() => null) })
    fireEvent.change(screen.getByRole('textbox', { name: 'Start with' }), {
      target: { value: '2.5' },
    })
    // No await between the click and the assertion: a popup opened later
    // than this would be blocked by the browser.
    fireEvent.click(screen.getByRole('button', { name: 'Connect ZeroSignal' }))
    expect(deps.openConnect).toHaveBeenCalledTimes(1)
    expect(deps.openConnect).toHaveBeenCalledWith({
      appName: 'Spending',
      cap: 2_500_000n,
    })
    expect(screen.getByRole('status')).toHaveTextContent(
      'Waiting for ZeroSignal…',
    )
    expect(
      screen.getByRole('button', { name: 'Connect ZeroSignal' }),
    ).toBeDisabled()
  })

  it.each([
    [{ kind: 'denied' }, 'You declined in ZeroSignal. Nothing was set up.'],
    [
      { kind: 'closed' },
      'The ZeroSignal window was closed before it answered. Nothing was set up.',
    ],
    [
      { kind: 'blocked' },
      'Your browser blocked the ZeroSignal window. Allow pop-ups for this page, then press Connect again.',
    ],
    [
      { kind: 'invalid', reason: 'wrong origin' },
      'ZeroSignal’s answer could not be used: wrong origin',
    ],
  ])('says what happened: %j', async (result, words) => {
    setup({
      loadAccount: vi.fn(() => null),
      openConnect: vi.fn(async () => result as ConnectResult),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect ZeroSignal' }))
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(words),
    )
    expect(
      screen.getByRole('button', { name: 'Connect ZeroSignal' }),
    ).toBeEnabled()
  })

  it('reports a failed connect', async () => {
    setup({
      loadAccount: vi.fn(() => null),
      openConnect: vi.fn(async () => {
        throw new Error('network down')
      }),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect ZeroSignal' }))
    expect(
      await screen.findByText('Connecting failed: network down'),
    ).toBeInTheDocument()
  })

  it('saves an approved account and starts the assistant', async () => {
    const { deps } = setup({
      loadAccount: vi.fn(() => null),
      openConnect: vi.fn(async () => approved()),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect ZeroSignal' }))
    await ready()
    expect(deps.saveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ address: ADDRESS }),
    )
    expect(deps.startClient).toHaveBeenCalledTimes(1)
    expect(
      screen.getByRole('button', { name: 'App account, balance $4.21' }),
    ).toBeInTheDocument()
  })

  it('warns when the browser would not keep the key', async () => {
    setup({
      loadAccount: vi.fn(() => null),
      openConnect: vi.fn(async () => approved()),
      saveAccount: vi.fn(() => false),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect ZeroSignal' }))
    expect(
      await screen.findByText(/would not save the app’s key/),
    ).toBeInTheDocument()
  })
})

describe('starting', () => {
  it('shows a start-up failure, and tries again', async () => {
    const client = { close: vi.fn() } as unknown as Client
    const { user, deps } = setup({
      startClient: vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(client),
    })
    expect(
      await screen.findByText('The assistant couldn’t start'),
    ).toBeInTheDocument()
    expect(screen.getByText('Could not start: offline')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await ready()
    expect(deps.startClient).toHaveBeenCalledTimes(2)
  })

  it('says so plainly when no model can be used', async () => {
    setup({ loadModels: vi.fn(async () => ({ choices: [], default: null })) })
    expect(
      await screen.findByText('No model is available right now'),
    ).toBeInTheDocument()
  })

  it('offers Connect again when the account is closed', async () => {
    setup({ readBalance: vi.fn(async () => null) })
    expect(
      await screen.findByRole('heading', {
        name: 'This app’s account is closed',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'App account, balance Closed' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('textbox', { name: 'Ask the assistant' }),
    ).not.toBeInTheDocument()
  })
})

describe('a conversation', () => {
  it('a starter question sends through the chat', async () => {
    const { user, calls } = setup()
    await user.click(await ready())
    expect(calls).toHaveLength(1)
    expect(calls[0].opts.messages.at(-1)).toEqual({
      role: 'user',
      content: STARTERS[0],
    })
    expect(screen.getByText(STARTERS[0], { selector: '.question' }))
  })

  it('shows a running answer’s status and lookups', async () => {
    const { user, calls } = setup()
    await ready()
    await ask(user, 'Any double charges lately?')
    expect(screen.getByText('Finding a node…')).toBeInTheDocument()
    act(() =>
      calls[0].opts.onProgress?.({
        status: 'looking-up',
        text: '',
        activity: [
          { id: '1', kind: 'tool', label: 'duplicate charges', state: 'done' },
          {
            id: '2',
            kind: 'web',
            label: 'doordash double charge',
            state: 'failed',
          },
          {
            id: '3',
            kind: 'web',
            label: 'help.doordash.com',
            state: 'running',
            url: 'https://help.doordash.com/x',
          },
        ],
      }),
    )
    expect(screen.getByText('Looking things up…')).toBeInTheDocument()
    const lookups = screen.getByRole('list', { name: 'Lookups' })
    const items = within(lookups).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('duplicate charges done')
    expect(items[1]).toHaveTextContent('doordash double charge failed')
    expect(within(items[2]).getByRole('link')).toHaveAttribute(
      'href',
      'https://help.doordash.com/x',
    )
    expect(items[2]).toHaveTextContent('running')
  })

  it('renders a finished answer with its sources and what it cost', async () => {
    const { user, calls } = setup()
    await ready()
    await ask(user, 'Has any subscription gone up this year?')
    await act(async () =>
      calls[0].resolve(
        answer({
          text: 'Yes: **Netflix**[¹](<https://help.netflix.com/plans>) went up.\n\n<script>alert(1)</script>',
          citations: [
            { url: 'https://help.netflix.com/plans', title: 'Netflix plans' },
          ],
          activity: [
            { id: '1', kind: 'tool', label: 'subscriptions', state: 'done' },
            { id: '2', kind: 'web', label: 'netflix price', state: 'done' },
          ],
        }),
      ),
    )
    expect(screen.getByText('Netflix', { selector: 'strong' }))
    const cite = screen.getByRole('link', { name: 'Source 1: Netflix plans' })
    expect(cite).toHaveAttribute('href', 'https://help.netflix.com/plans')
    expect(cite).toHaveAttribute('target', '_blank')
    expect(cite).toHaveAttribute('rel', 'noopener noreferrer')
    expect(document.querySelector('.answer-text script')).toBeNull()
    const sources = screen.getByText('Sources').parentElement!
    expect(sources).toHaveTextContent('Netflix plans')
    expect(sources).toHaveTextContent('help.netflix.com')

    expect(screen.getByText('$0.0021')).toBeInTheDocument()
    expect(screen.getByText('14,212 tokens in, 388 out')).toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: '2 lookups' })
    expect(screen.queryByRole('list', { name: 'Lookups' })).toBeNull()
    await user.click(toggle)
    expect(screen.getByRole('list', { name: 'Lookups' })).toHaveTextContent(
      'netflix price',
    )
  })

  it('says when the cost isn’t known, and shows a problem', async () => {
    const { user, calls } = setup()
    await ready()
    await ask(user, 'Hi')
    await act(async () =>
      calls[0].resolve(
        answer({
          text: '',
          cost: null,
          tokens: null,
          ended: 'failed',
          error: new Error('boom'),
        }),
      ),
    )
    expect(screen.getByText('cost not known yet')).toBeInTheDocument()
    expect(
      screen.getByText('Something went wrong. Try again in a moment.'),
    ).toBeInTheDocument()
  })

  it('Stop ends the running answer', async () => {
    const { user, calls } = setup()
    await ready()
    await ask(user, 'Hi')
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    expect(calls[0].opts.signal?.aborted).toBe(true)
    await act(async () =>
      calls[0].resolve(answer({ text: '', ended: 'stopped', cost: 0 })),
    )
    expect(screen.getByText('Stopped.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
  })

  it('New chat empties the conversation', async () => {
    const { user, calls } = setup()
    await ready()
    await ask(user, 'Hi')
    await act(async () => calls[0].resolve(answer()))
    await user.click(screen.getByRole('button', { name: 'New chat' }))
    expect(await ready()).toBeInTheDocument()
    expect(screen.queryByText('Hi', { selector: '.question' })).toBeNull()
  })

  it('reads the model, web search and month on screen when a question is sent', async () => {
    const { user, calls } = setup()
    await ready()
    await user.click(screen.getByRole('switch', { name: 'Web search' }))
    await user.selectOptions(
      screen.getByRole('combobox', { name: /^Model/ }),
      'model-b',
    )
    await user.click(screen.getByRole('button', { name: 'Previous month' }))
    await ask(user, 'Hi')
    expect(calls[0].opts.web).toBe(true)
    expect(calls[0].opts.model.id).toBe('model-b')
    const system = calls[0].opts.messages[0]
    expect(system.role).toBe('system')
    expect(system.content).toContain('Month on screen: November 2026')

    await act(async () => calls[0].resolve(answer()))
    await user.click(screen.getByRole('switch', { name: 'Web search' }))
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    await ask(user, 'Again')
    expect(calls[1].opts.web).toBe(false)
    expect(calls[1].opts.messages[0].content).toContain(
      'Month on screen: December 2026',
    )
  })

  it('Enter sends, Shift+Enter is a new line, and composing never sends', async () => {
    const { user, calls } = setup()
    await ready()
    await user.type(question(), 'a{Shift>}{Enter}{/Shift}b')
    expect(question()).toHaveValue('a\nb')
    fireEvent.keyDown(question(), { key: 'Enter', isComposing: true })
    expect(calls).toHaveLength(0)
    await user.type(question(), '{Enter}')
    expect(calls).toHaveLength(1)
    expect(question()).toHaveValue('')
  })
})

describe('approvals', () => {
  async function running() {
    const ctx = setup()
    await ready()
    await ask(ctx.user, 'Sort out my uncategorised transactions')
    const tool = (name: string) =>
      ctx.calls[0].opts.tools.find((t) => t.name === name)!
    return { ...ctx, tool }
  }

  it('files transactions once approved, and lights them up', async () => {
    const { store, user, tool, calls } = await running()
    const ids = searchTransactions(store.get(), {
      from: '2026-12-01',
      to: '2026-12-31',
      category: 'uncategorised',
    }).rows.map((t) => t.id)
    let done!: Promise<string>
    act(() => {
      done = tool('set_category').run(
        { transaction_ids: ids, category: 'Shopping' },
        calls[0].opts.signal,
      )
    })
    const card = screen.getByRole('region', {
      name: 'File 7 transactions under Shopping',
    })
    expect(within(card).getAllByRole('listitem')).toHaveLength(7)
    expect(card).toHaveTextContent('HARMON & VANCE LLP')
    expect(card).toHaveTextContent('$250.00')
    expect(card).toHaveTextContent('now Uncategorised')
    expect(
      screen.getByText(
        'Approval needed: File 7 transactions under Shopping. Approve or decline below.',
      ),
    ).toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: 'Approve' }))
    expect(await done).toMatch(/^Done: 7 transactions filed under Shopping/)
    expect(screen.queryByRole('region', { name: /File 7/ })).toBeNull()
    const filed = store.get().transactions.filter((t) => ids.includes(t.id))
    expect(filed.map((t) => t.category)).toEqual(ids.map(() => 'Shopping'))
    expect(isHighlighted(ids[0])).toBe(true)
    expect(isHighlighted('category:Shopping')).toBe(true)
  })

  it('declining changes nothing', async () => {
    const { store, user, tool, calls } = await running()
    const before = store.get()
    let done!: Promise<string>
    act(() => {
      done = tool('set_budget').run(
        { category: 'Dining', monthly_amount: 300 },
        calls[0].opts.signal,
      )
    })
    const card = screen.getByRole('region', {
      name: 'Set the Dining budget to $300.00 a month',
    })
    expect(card).toHaveTextContent('Now $330.00 a month.')
    await user.click(within(card).getByRole('button', { name: 'Decline' }))
    expect(await done).toMatch(/declined/)
    expect(store.get()).toBe(before)
  })

  it('sets and removes a budget once approved', async () => {
    const { store, user, tool, calls } = await running()
    let done!: Promise<string>
    act(() => {
      done = tool('set_budget').run(
        { category: 'Dining', monthly_amount: null },
        calls[0].opts.signal,
      )
    })
    const card = screen.getByRole('region', {
      name: 'Remove the Dining budget',
    })
    await user.click(within(card).getByRole('button', { name: 'Approve' }))
    await done
    expect(store.get().budgets.some((b) => b.category === 'Dining')).toBe(false)
  })

  it('the closed sheet’s button shows that an approval is waiting', async () => {
    window.matchMedia = (query: string) =>
      ({
        matches: query.includes('max-width'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList
    const { calls, user, store } = setup()
    const toggle = screen.getByRole('button', { name: /^Assistant/ })
    await user.click(toggle)
    await ask(user, 'Sort it out')
    await user.click(screen.getByRole('button', { name: 'Close assistant' }))
    expect(toggle).toHaveAccessibleName('Assistant')

    const id = store.get().transactions[0].id
    act(() => {
      void calls[0].opts.tools
        .find((t) => t.name === 'set_category')!
        .run({ transaction_ids: [id], category: 'Other' }, calls[0].opts.signal)
        // Unmounting clears the chat, which aborts the wait for an answer.
        .catch(() => {})
    })
    expect(toggle).toHaveAccessibleName(
      'Assistant 1 change waiting for your approval',
    )
    expect(toggle).toHaveClass('has-attention')
  })
})

describe('the account chip', () => {
  it('shows the balance and the address', async () => {
    const { user } = setup()
    await ready()
    await user.click(
      screen.getByRole('button', { name: 'App account, balance $4.21' }),
    )
    const address = screen.getByText('Q7ZK2N…4MBA')
    expect(address).toHaveAttribute('title', ADDRESS)
  })

  it('Add money for the same account keeps the conversation', async () => {
    const { user, deps, calls } = setup({
      openConnect: vi.fn(async () => approved()),
    })
    await ready()
    await ask(user, 'Hi')
    await act(async () => calls[0].resolve(answer()))
    await user.click(
      screen.getByRole('button', { name: 'App account, balance $4.21' }),
    )
    await user.click(screen.getByRole('button', { name: 'Add money' }))
    expect(
      screen.getByText(/Set the balance you want the app’s account to have/),
    ).toBeInTheDocument()
    vi.mocked(deps.readBalance).mockResolvedValue(9_000_000n)
    fireEvent.click(screen.getByRole('button', { name: 'Add money' }))
    expect(
      await screen.findByRole('button', { name: 'App account, balance $9.00' }),
    ).toBeInTheDocument()
    expect(deps.startClient).toHaveBeenCalledTimes(1)
    expect(deps.stopClient).not.toHaveBeenCalled()
    expect(
      screen.getByText('Hi', { selector: '.question' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Set the balance you want/)).toBeNull()
  })

  it('a new account restarts the session', async () => {
    const { user, deps } = setup({
      openConnect: vi.fn(async () => approved('NEWADDRESS234567890')),
    })
    await ready()
    await user.click(
      screen.getByRole('button', { name: 'App account, balance $4.21' }),
    )
    await user.click(screen.getByRole('button', { name: 'Add money' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add money' }))
    await waitFor(() => expect(deps.startClient).toHaveBeenCalledTimes(2))
    expect(deps.stopClient).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.startClient).mock.calls[1][0].address).toBe(
      'NEWADDRESS234567890',
    )
    await ready()
  })

  it('forgets the account after asking', async () => {
    const { user, deps } = setup()
    await ready()
    await user.click(
      screen.getByRole('button', { name: 'App account, balance $4.21' }),
    )
    await user.click(
      screen.getByRole('button', { name: 'Forget this account…' }),
    )
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Forget this app’s account on this device?The money stays in the account. Connect again to use it, or switch the app off in ZeroSignal → Settings → App accounts to get it back.',
    )
    await user.click(screen.getByRole('button', { name: 'Forget' }))
    expect(
      await screen.findByRole('heading', { name: 'Ask about your spending' }),
    ).toBeInTheDocument()
    expect(deps.forgetAccount).toHaveBeenCalled()
    expect(deps.stopClient).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument()
  })

  it('Connect, with no account, brings the form into view', async () => {
    const { user } = setup({ loadAccount: vi.fn(() => null) })
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => {
        cb(0)
        return 0
      })
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    expect(screen.getByRole('textbox', { name: 'Start with' })).toHaveFocus()
    raf.mockRestore()
  })
})

describe('lifecycle', () => {
  it('closes the client when the page is hidden', async () => {
    const { client } = setup()
    await ready()
    window.dispatchEvent(new Event('pagehide'))
    expect(client.close).toHaveBeenCalled()
  })
})
