import type { Client } from '@txnlab/zerosignal'
import { ZsError } from '@txnlab/zerosignal'

import type {
  AssistantModel,
  Charge,
  ChatMessage,
  Progress,
  Tool,
  ToolAnswer,
  ToolLoopOptions,
} from '../zs'
import {
  MODEL as TEST_MODEL,
  call,
  committed,
  done,
  fakeClient,
  receipt,
  text,
} from '../zs/testing'
import { MAX_HISTORY_EXCHANGES, createChat } from './chat'
import type { ChatDeps } from './chat'

const client = {} as Client

const MODEL: AssistantModel = {
  id: 'test-model',
  members: ['test-model'],
  inputUsdPer1m: 1,
  outputUsdPer1m: 1,
  contextWindow: 100_000,
  maxOutputTokens: 4000,
  reasoning: false,
}

/** An answer whose payment is sent at once, at the cost it shows. */
function answer(over: Partial<ToolAnswer> = {}): ToolAnswer {
  const cost = over.cost === undefined ? 1200 : over.cost
  const tokens =
    over.tokens === undefined
      ? { input: 100, output: 20, reasoning: 0 }
      : over.tokens
  return {
    text: 'An answer.',
    citations: [],
    activity: [],
    lookups: [],
    cost,
    tokens,
    ended: 'answered',
    truncated: false,
    empty: false,
    error: null,
    settled: Promise.resolve({ cost, tokens }),
    ...over,
  }
}

const CHARGE: Charge = {
  cost: 1200,
  tokens: { input: 100, output: 20, reasoning: 0 },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

type Ask = NonNullable<ChatDeps['ask']>

function setup(over: Partial<ChatDeps> = {}) {
  const ask = vi.fn<Ask>(async () => answer())
  const chat = createChat({
    client,
    model: () => MODEL,
    web: () => false,
    tools: [],
    context: () => 'CONTEXT PACK',
    ask,
    ...over,
  })
  /** What the n-th request sent: the call's options. */
  const sent = (n: number): ToolLoopOptions => ask.mock.calls[n][1]
  const settledChat = () =>
    vi.waitFor(() => expect(chat.get().busy).toBe(false))
  return { chat, ask, sent, settledChat }
}

const roles = (messages: readonly ChatMessage[]) => messages.map((m) => m.role)
const contents = (messages: readonly ChatMessage[]) =>
  messages.map((m) => m.content)

/** Asks one question and waits for its answer. */
async function exchange(
  s: ReturnType<typeof setup>,
  question: string,
  reply: ToolAnswer,
) {
  s.ask.mockResolvedValueOnce(reply)
  s.chat.send(question)
  await s.settledChat()
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('what is sent', () => {
  it('sends the system message, then the question', async () => {
    const s = setup()
    s.chat.send('How much on coffee?')
    await s.settledChat()
    const { messages } = s.sent(0)
    expect(roles(messages)).toEqual(['system', 'user'])
    expect(messages[0].content).toContain(
      'You are the assistant inside Spending',
    )
    expect(messages[0].content.endsWith('CONTEXT PACK')).toBe(true)
    expect(messages[1]).toEqual({
      role: 'user',
      content: 'How much on coffee?',
    })
  })

  it('trims the question, and ignores a blank one', async () => {
    const s = setup()
    s.chat.send('   \n ')
    expect(s.ask).not.toHaveBeenCalled()
    expect(s.chat.get().turns).toEqual([])
    s.chat.send('  hello  ')
    await s.settledChat()
    expect(s.chat.get().turns[0].question).toBe('hello')
    expect(s.sent(0).messages.at(-1)).toEqual({
      role: 'user',
      content: 'hello',
    })
  })

  it('passes the client’s model, tools and a signal, reading model and web per question', async () => {
    let web = false
    let model = MODEL
    const tools = [
      {
        name: 'a',
        description: 'd',
        parameters: {},
        label: () => 'a',
        run: async () => '',
      },
    ]
    const s = setup({ web: () => web, model: () => model, tools })
    s.chat.send('one')
    await s.settledChat()
    expect(s.sent(0).model).toBe(MODEL)
    expect(s.sent(0).web).toBe(false)
    expect(s.sent(0).tools).toBe(tools)
    expect(s.sent(0).signal).toBeInstanceOf(AbortSignal)
    expect(s.sent(0).messages[0].content).toContain("can't search the web")

    web = true
    model = { ...MODEL, id: 'other' }
    s.chat.send('two')
    await s.settledChat()
    expect(s.sent(1).model.id).toBe('other')
    expect(s.sent(1).web).toBe(true)
    expect(s.sent(1).messages[0].content).toContain('zs_web_search')
    expect(s.ask.mock.calls[0][0]).toBe(client)
  })

  it('builds the context pack fresh for every question', async () => {
    let n = 0
    const s = setup({ context: () => `PACK ${++n}` })
    await exchange(s, 'one', answer())
    await exchange(s, 'two', answer())
    expect(s.sent(0).messages[0].content.endsWith('PACK 1')).toBe(true)
    expect(s.sent(1).messages[0].content.endsWith('PACK 2')).toBe(true)
    expect(s.sent(1).messages[0].content).not.toContain('PACK 1')
  })
})

describe('history', () => {
  it('sends each earlier question and its answer with the next', async () => {
    const s = setup()
    await exchange(s, 'q1', answer({ text: 'a1' }))
    await exchange(s, 'q2', answer({ text: 'a2' }))
    s.chat.send('q3')
    await s.settledChat()
    expect(roles(s.sent(1).messages)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ])
    expect(contents(s.sent(1).messages).slice(1)).toEqual(['q1', 'a1', 'q2'])
    expect(roles(s.sent(2).messages)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ])
    expect(contents(s.sent(2).messages).slice(1)).toEqual([
      'q1',
      'a1',
      'q2',
      'a2',
      'q3',
    ])
  })

  it('keeps only the answer’s text: no tool traffic and no citation links', async () => {
    const s = setup()
    await exchange(
      s,
      'q1',
      answer({
        text: 'Halcyon sells home goods [¹](<https://halcyon.example/about>).',
        lookups: [{ name: 'x', label: 'x', args: {}, ok: true }],
      }),
    )
    s.chat.send('q2')
    await s.settledChat()
    const history = s.sent(1).messages
    expect(history).toHaveLength(4)
    expect(history[2]).toEqual({
      role: 'assistant',
      content: 'Halcyon sells home goods.',
    })
    expect(history.some((m) => m.role === 'tool')).toBe(false)
  })

  it('leaves out a question that got no answer text, so no two users meet', async () => {
    const s = setup()
    await exchange(
      s,
      'q1',
      answer({
        text: '',
        ended: 'failed',
        error: new Error('down'),
        empty: false,
      }),
    )
    await exchange(s, 'q2', answer({ text: 'a2', empty: false }))
    await exchange(s, 'q3', answer({ text: '', empty: true }))
    s.chat.send('q4')
    await s.settledChat()
    expect(contents(s.sent(1).messages).slice(1)).toEqual(['q2'])
    expect(contents(s.sent(3).messages).slice(1)).toEqual(['q2', 'a2', 'q4'])
    for (const call of [0, 1, 2, 3]) {
      const r = roles(s.sent(call).messages)
      r.forEach((role, i) => {
        if (role === 'user') expect(r[i + 1]).not.toBe('user')
      })
    }
    // The turns themselves stay on screen.
    expect(s.chat.get().turns.map((t) => t.question)).toEqual([
      'q1',
      'q2',
      'q3',
      'q4',
    ])
  })

  it('keeps the part of an answer that arrived before it failed', async () => {
    const s = setup()
    await exchange(
      s,
      'q1',
      answer({ text: 'Part of it', ended: 'failed', error: new Error('cut') }),
    )
    s.chat.send('q2')
    await s.settledChat()
    expect(contents(s.sent(1).messages).slice(1)).toEqual([
      'q1',
      'Part of it',
      'q2',
    ])
  })

  it(`sends all ${MAX_HISTORY_EXCHANGES} earlier exchanges, and drops the oldest at one more`, async () => {
    expect(MAX_HISTORY_EXCHANGES).toBe(8)
    const s = setup()
    for (let i = 1; i <= 10; i++) {
      await exchange(s, `q${i}`, answer({ text: `a${i}` }))
    }
    // The 9th question carries exactly 8 earlier exchanges: q1 to q8.
    const ninth = s.sent(8).messages
    expect(ninth).toHaveLength(1 + 8 * 2 + 1)
    expect(ninth[1].content).toBe('q1')
    expect(ninth.at(-2)?.content).toBe('a8')
    expect(ninth.at(-1)?.content).toBe('q9')
    // The 10th has 8 as well: q1 is gone and q2 to q9 remain.
    const tenth = s.sent(9).messages
    expect(tenth).toHaveLength(1 + 8 * 2 + 1)
    expect(tenth[1].content).toBe('q2')
    expect(tenth.at(-1)?.content).toBe('q10')
    // The 8th question, at the boundary below, still carries only 7.
    expect(s.sent(7).messages).toHaveLength(1 + 7 * 2 + 1)
  })

  it('still shows every turn on screen once the history is bounded', async () => {
    const s = setup()
    for (let i = 1; i <= 10; i++) await exchange(s, `q${i}`, answer())
    expect(s.chat.get().turns).toHaveLength(10)
  })
})

describe('the answer', () => {
  it('shows progress while running, then the result', async () => {
    const held = deferred<ToolAnswer>()
    const s = setup()
    s.ask.mockImplementationOnce(() => held.promise)
    s.chat.send('q')
    const running = s.chat.get().turns[0]
    expect(running.running).toBe(true)
    expect(running.result).toBeNull()
    expect(running.progress).toEqual({
      status: 'finding-node',
      text: '',
      activity: [],
    })
    expect(s.chat.get().busy).toBe(true)

    const progress: Progress = {
      status: 'answering',
      text: 'Part',
      activity: [{ id: '1', kind: 'tool', label: 'x', state: 'running' }],
    }
    s.sent(0).onProgress?.(progress)
    expect(s.chat.get().turns[0].progress).toBe(progress)

    held.resolve(
      answer({ text: 'Whole', cost: 5, activity: progress.activity as never }),
    )
    await s.settledChat()
    const done = s.chat.get().turns[0]
    expect(done.running).toBe(false)
    expect(done.progress).toBeNull()
    expect(done.result).toMatchObject({
      text: 'Whole',
      costMicroUsdc: 5,
      tokens: { input: 100, output: 20, reasoning: 0 },
      ended: 'answered',
      truncated: false,
      empty: false,
      problem: null,
    })
    expect(done.result?.activity).toEqual(progress.activity)
  })

  it('renumbers citations by first use, one number per source', async () => {
    const s = setup()
    await exchange(
      s,
      'q',
      answer({
        text: 'A [³](<https://a.example/x>) B [¹](<https://b.example/>) C [²](<https://a.example/x>)',
        citations: [
          { url: 'https://b.example/', title: 'B site' },
          { url: 'https://a.example/x', title: 'A page' },
        ],
      }),
    )
    const result = s.chat.get().turns[0].result!
    expect(result.text).toBe(
      'A [¹](<https://a.example/x>) B [²](<https://b.example/>) C [¹](<https://a.example/x>)',
    )
    expect(result.sources).toEqual([
      { n: 1, url: 'https://a.example/x', title: 'A page' },
      { n: 2, url: 'https://b.example/', title: 'B site' },
    ])
  })

  describe('problem lines', () => {
    const problem = async (reply: ToolAnswer) => {
      const s = setup()
      await exchange(s, 'q', reply)
      return s.chat.get().turns[0].result!.problem
    }

    it('has none for a clean answer', async () => {
      expect(await problem(answer())).toBeNull()
    })

    it('uses the SDK error’s line for a failed answer', async () => {
      const funds = new ZsError({
        kind: 'funds',
        code: 'insufficient_funds',
        message: 'no money',
        paid: false,
      })
      expect(
        await problem(answer({ text: '', ended: 'failed', error: funds })),
      ).toMatch(/can’t pay for this answer/)
      expect(
        await problem(
          answer({ text: '', ended: 'failed', error: new Error('x') }),
        ),
      ).toMatch(/^Something went wrong/)
    })

    it('says Stopped for a stopped answer, whatever its error', async () => {
      expect(
        await problem(answer({ ended: 'stopped', error: new Error('x') })),
      ).toBe('Stopped.')
      expect(await problem(answer({ ended: 'stopped', error: null }))).toBe(
        'Stopped.',
      )
    })

    it('explains an answer made at the round limit', async () => {
      expect(await problem(answer({ ended: 'round-limit' }))).toMatch(
        /looked things up for as long as it is allowed/,
      )
    })

    it('explains a cut-off answer', async () => {
      expect(await problem(answer({ truncated: true }))).toMatch(/cut off/)
    })

    it('explains an empty answer', async () => {
      expect(await problem(answer({ text: '', empty: true }))).toMatch(
        /gave no answer/,
      )
    })

    it('keeps the text of a failed answer beside its line', async () => {
      const s = setup()
      await exchange(
        s,
        'q',
        answer({ text: 'So far', ended: 'failed', error: new Error('x') }),
      )
      const result = s.chat.get().turns[0].result!
      expect(result.text).toBe('So far')
      expect(result.problem).not.toBeNull()
      expect(result.ended).toBe('failed')
    })
  })

  it('finishes with a line if the ask itself throws, its cost unknown', async () => {
    const onSettled = vi.fn()
    const s = setup({ onSettled })
    s.ask.mockRejectedValueOnce(new Error('boom'))
    s.chat.send('q')
    await s.settledChat()
    const turn = s.chat.get().turns[0]
    expect(turn.running).toBe(false)
    expect(turn.result?.ended).toBe('failed')
    expect(turn.result?.problem).toMatch(/Something went wrong/)
    // It may have paid: the cost is unknown, not nothing, and the balance is
    // worth reading again.
    expect(turn.result?.costMicroUsdc).toBeNull()
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it('finishes with a line, and is not stuck busy, if the context cannot be built', async () => {
    const s = setup({
      context: () => {
        throw new Error('boom')
      },
    })
    s.chat.send('q')
    await s.settledChat()
    expect(s.ask).not.toHaveBeenCalled()
    const turn = s.chat.get().turns[0]
    expect(turn.running).toBe(false)
    expect(turn.result?.problem).toMatch(/Something went wrong/)
    // Not stuck: the box accepts the next question.
    s.chat.send('again')
    expect(s.chat.get().turns).toHaveLength(2)
  })
})

describe('busy', () => {
  it('ignores a question while one is running', async () => {
    const held = deferred<ToolAnswer>()
    const s = setup()
    s.ask.mockImplementationOnce(() => held.promise)
    s.chat.send('first')
    s.chat.send('second')
    expect(s.ask).toHaveBeenCalledTimes(1)
    expect(s.chat.get().turns).toHaveLength(1)
    held.resolve(answer())
    await s.settledChat()
    s.chat.send('second')
    expect(s.chat.get().turns).toHaveLength(2)
  })
})

describe('stop', () => {
  /** An ask that waits to be stopped, as the real loop does. */
  function stoppable(s: ReturnType<typeof setup>, text: string) {
    s.ask.mockImplementationOnce(
      (_client, opts) =>
        new Promise<ToolAnswer>((resolve) => {
          opts.signal!.addEventListener('abort', () =>
            resolve(
              answer({
                text,
                ended: 'stopped',
                error: opts.signal!.reason,
                empty: false,
              }),
            ),
          )
        }),
    )
  }

  it('aborts the running answer, which finishes with what had arrived', async () => {
    const s = setup()
    stoppable(s, 'Half an ans')
    s.chat.send('q')
    expect(s.sent(0).signal?.aborted).toBe(false)
    s.chat.stop()
    expect(s.sent(0).signal?.aborted).toBe(true)
    await s.settledChat()
    const result = s.chat.get().turns[0].result!
    expect(result.text).toBe('Half an ans')
    expect(result.ended).toBe('stopped')
    expect(result.problem).toBe('Stopped.')
  })

  it('lets the next question go, with the partial answer in the history', async () => {
    const s = setup()
    stoppable(s, 'Half')
    s.chat.send('q1')
    s.chat.stop()
    await s.settledChat()
    s.chat.send('q2')
    await s.settledChat()
    expect(contents(s.sent(1).messages).slice(1)).toEqual(['q1', 'Half', 'q2'])
  })

  it('does nothing when no answer is running', async () => {
    const s = setup()
    const before = s.chat.get()
    s.chat.stop()
    expect(s.chat.get()).toBe(before)
    await exchange(s, 'q', answer())
    const done = s.chat.get()
    s.chat.stop()
    expect(s.chat.get()).toBe(done)
  })

  it('does not abort the next answer through the last one’s signal', async () => {
    const s = setup()
    await exchange(s, 'q1', answer())
    s.chat.send('q2')
    s.chat.stop()
    expect(s.sent(0).signal?.aborted).toBe(false)
    expect(s.sent(1).signal?.aborted).toBe(true)
  })
})

describe('clear', () => {
  it('empties the conversation and its history', async () => {
    const s = setup()
    await exchange(s, 'q1', answer({ text: 'a1' }))
    s.chat.clear()
    expect(s.chat.get()).toMatchObject({ turns: [], busy: false })
    s.chat.send('q2')
    await s.settledChat()
    expect(contents(s.sent(1).messages).slice(1)).toEqual(['q2'])
  })

  it('stops a running answer, and its late arrival does not write into the new conversation', async () => {
    const old = deferred<ToolAnswer>()
    const s = setup()
    s.ask.mockImplementationOnce(() => old.promise)
    s.chat.send('old question')
    const oldOptions = s.sent(0)
    s.chat.clear()
    expect(oldOptions.signal?.aborted).toBe(true)
    expect(s.chat.get()).toEqual({ turns: [], busy: false, paying: true })

    // Not busy: a new question can start at once.
    const fresh = deferred<ToolAnswer>()
    s.ask.mockImplementationOnce(() => fresh.promise)
    s.chat.send('new question')
    const afterSend = s.chat.get()

    // The old answer's callbacks and result arrive late.
    oldOptions.onProgress?.({
      status: 'answering',
      text: 'stale',
      activity: [],
    })
    old.resolve(answer({ text: 'stale answer' }))
    await Promise.resolve()
    await Promise.resolve()
    expect(s.chat.get()).toBe(afterSend)
    expect(s.chat.get().turns).toHaveLength(1)
    expect(s.chat.get().turns[0].question).toBe('new question')
    expect(s.chat.get().busy).toBe(true)

    fresh.resolve(answer({ text: 'fresh answer' }))
    await s.settledChat()
    expect(s.chat.get().turns).toHaveLength(1)
    expect(s.chat.get().turns[0].result?.text).toBe('fresh answer')
    // And the stale answer is not in its history.
    s.chat.send('third')
    await s.settledChat()
    expect(contents(s.sent(2).messages).slice(1)).toEqual([
      'new question',
      'fresh answer',
      'third',
    ])
  })

  it('also ignores a cleared answer that fails late', async () => {
    let failOld!: (reason: unknown) => void
    const s = setup()
    s.ask.mockImplementationOnce(
      () => new Promise<ToolAnswer>((_, reject) => (failOld = reject)),
    )
    s.chat.send('old')
    s.chat.clear()
    s.ask.mockImplementationOnce(() => deferred<ToolAnswer>().promise)
    s.chat.send('new')
    const afterSend = s.chat.get()
    failOld(new Error('late'))
    await Promise.resolve()
    await Promise.resolve()
    expect(s.chat.get()).toBe(afterSend)
    expect(s.chat.get().busy).toBe(true)
  })

  it('still reports the cleared answer’s payment as settled', async () => {
    const onSettled = vi.fn()
    const old = deferred<ToolAnswer>()
    const s = setup({ onSettled })
    s.ask.mockImplementationOnce(() => old.promise)
    s.chat.send('q')
    s.chat.clear()
    old.resolve(answer())
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1))
  })
})

describe('onSettled', () => {
  it('is called once the payments are sent, and not before', async () => {
    const onSettled = vi.fn()
    const settled = deferred<Charge>()
    const s = setup({ onSettled })
    await exchange(s, 'q', answer({ settled: settled.promise }))
    await Promise.resolve()
    expect(s.chat.get().busy).toBe(false)
    expect(onSettled).not.toHaveBeenCalled()
    settled.resolve(CHARGE)
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1))
  })

  it('is called for a failed answer too, since it may have paid', async () => {
    const onSettled = vi.fn()
    const s = setup({ onSettled })
    await exchange(
      s,
      'q',
      answer({ text: '', ended: 'failed', error: new Error('x') }),
    )
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1))
  })
})

describe('idle', () => {
  /** Whether `p` has settled, after pending callbacks run. */
  async function isDone(p: Promise<unknown>): Promise<boolean> {
    let done = false
    void p.then(() => (done = true))
    for (let i = 0; i < 10; i++) await Promise.resolve()
    return done
  }

  it('resolves at once when nothing was asked', async () => {
    expect(await isDone(setup().chat.idle())).toBe(true)
  })

  it('waits for the running answer, then for its payments', async () => {
    const held = deferred<ToolAnswer>()
    const settled = deferred<Charge>()
    const s = setup()
    s.ask.mockImplementationOnce(() => held.promise)
    s.chat.send('q')
    const idle = s.chat.idle()
    expect(await isDone(idle)).toBe(false)
    held.resolve(answer({ settled: settled.promise }))
    await s.settledChat()
    expect(await isDone(idle)).toBe(false)
    settled.resolve(CHARGE)
    expect(await isDone(idle)).toBe(true)
  })

  it('waits for a cleared answer to end and pay, which clear does not', async () => {
    const held = deferred<ToolAnswer>()
    const settled = deferred<Charge>()
    const s = setup()
    s.ask.mockImplementationOnce(() => held.promise)
    s.chat.send('q')
    s.chat.clear()
    const idle = s.chat.idle()
    expect(await isDone(idle)).toBe(false)
    // After the abort the answer still reads for its receipt, then pays.
    held.resolve(answer({ ended: 'stopped', settled: settled.promise }))
    expect(await isDone(idle)).toBe(false)
    settled.resolve(CHARGE)
    expect(await isDone(idle)).toBe(true)
  })

  it('waits for an answer that starts while it waits', async () => {
    const firstPaid = deferred<Charge>()
    const second = deferred<ToolAnswer>()
    const s = setup()
    s.ask.mockResolvedValueOnce(answer({ settled: firstPaid.promise }))
    s.ask.mockImplementationOnce(() => second.promise)
    s.chat.send('one')
    const idle = s.chat.idle()
    await s.settledChat()
    s.chat.send('two')
    firstPaid.resolve(CHARGE)
    expect(await isDone(idle)).toBe(false)
    second.resolve(answer())
    expect(await isDone(idle)).toBe(true)
  })

  it('never rejects, when the ask throws or onSettled does', async () => {
    const s = setup({
      onSettled: () => {
        throw new Error('balance read failed')
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    s.ask.mockRejectedValueOnce(new Error('boom'))
    s.chat.send('q1')
    await expect(s.chat.idle()).resolves.toBeUndefined()
    s.chat.send('q2')
    await expect(s.chat.idle()).resolves.toBeUndefined()
  })
})

describe('state identity', () => {
  it('gives the same state until something changes', () => {
    const s = setup()
    expect(s.chat.get()).toBe(s.chat.get())
  })

  it('makes a new state and new turn objects only for what changed', async () => {
    const held = deferred<ToolAnswer>()
    const s = setup()
    const listener = vi.fn()
    s.chat.subscribe(listener)
    const s0 = s.chat.get()

    await exchange(s, 'first', answer())
    const afterFirst = s.chat.get()
    const firstTurn = afterFirst.turns[0]
    expect(afterFirst).not.toBe(s0)
    expect(afterFirst.turns).not.toBe(s0.turns)

    s.ask.mockImplementationOnce(() => held.promise)
    s.chat.send('second')
    const afterSend = s.chat.get()
    expect(afterSend).not.toBe(afterFirst)
    expect(afterSend.turns[0]).toBe(firstTurn)
    const secondTurn = afterSend.turns[1]

    s.sent(1).onProgress?.({ status: 'thinking', text: '', activity: [] })
    const afterProgress = s.chat.get()
    expect(afterProgress).not.toBe(afterSend)
    expect(afterProgress.turns[1]).not.toBe(secondTurn)
    expect(afterProgress.turns[0]).toBe(firstTurn)

    held.resolve(answer())
    await s.settledChat()
    const end = s.chat.get()
    expect(end.turns[0]).toBe(firstTurn)
    expect(end.turns[1]).not.toBe(afterProgress.turns[1])

    s.chat.clear()
    expect(s.chat.get()).not.toBe(end)
  })

  it('tells listeners once per change, and not after they leave', async () => {
    const s = setup()
    const listener = vi.fn()
    const off = s.chat.subscribe(listener)
    const held = deferred<ToolAnswer>()
    s.ask.mockImplementationOnce(() => held.promise)
    s.chat.send('q')
    expect(listener).toHaveBeenCalledTimes(1)
    s.sent(0).onProgress?.({ status: 'waiting', text: '', activity: [] })
    expect(listener).toHaveBeenCalledTimes(2)
    // Once as it finishes, and once more when its payment is sent.
    held.resolve(answer())
    await vi.waitFor(() => expect(s.chat.get().paying).toBe(false))
    expect(listener).toHaveBeenCalledTimes(4)
    off()
    s.chat.clear()
    expect(listener).toHaveBeenCalledTimes(4)
  })
})

describe('stop, with the real answer loop', () => {
  /** A chat over a fake Client whose one turn holds before event `at`. */
  function live(
    events: Parameters<typeof fakeClient>[0][number]['events'],
    at: number,
  ) {
    const more = deferred<void>()
    const fake = fakeClient([
      { events, hold: { at, until: more.promise } },
      { events: [committed(), text('next'), receipt(1), done()] },
    ])
    const onSettled = vi.fn()
    const find: Tool = {
      name: 'find',
      description: 'Finds.',
      parameters: { type: 'object' },
      label: () => 'Find',
      run: vi.fn(async () => 'found'),
    }
    const chat = createChat({
      client: fake.client,
      model: () => TEST_MODEL,
      web: () => false,
      tools: [find],
      context: () => 'CONTEXT PACK',
      onSettled,
    })
    /** Resolves once the turn's text so far is on screen. */
    const showing = (t: string) =>
      vi.waitFor(() => expect(chat.get().turns.at(-1)?.progress?.text).toBe(t))
    return { ...fake, chat, more, onSettled, find, showing }
  }

  const paidTurn = () => [
    committed(),
    text('Half'),
    call('c1', 'find', '{}'),
    receipt(700),
    done(),
  ]

  it('ends a paid answer at once, reads its stream to the end, then fills in its cost', async () => {
    const t = live(paidTurn(), 2)
    t.chat.send('q')
    await t.showing('Half')
    t.chat.stop()
    await vi.waitFor(() => expect(t.chat.get().busy).toBe(false))
    expect(t.signals[0]?.aborted).toBe(false)
    const stopped = t.chat.get().turns[0]
    expect(stopped.running).toBe(false)
    expect(stopped.result).toMatchObject({
      text: 'Half',
      ended: 'stopped',
      problem: 'Stopped.',
      costMicroUsdc: null,
      tokens: null,
    })
    expect(t.chat.get().paying).toBe(true)
    expect(t.onSettled).not.toHaveBeenCalled()

    t.more.resolve()
    await vi.waitFor(() => expect(t.chat.get().paying).toBe(false))
    const paid = t.chat.get().turns[0]
    expect(paid.result).not.toBe(stopped.result)
    expect(paid.result).toMatchObject({
      text: 'Half',
      ended: 'stopped',
      costMicroUsdc: 700,
      tokens: { input: 100, output: 10, reasoning: 0 },
    })
    expect(t.onSettled).toHaveBeenCalledTimes(1)
    // The call that came in the background was not run, and no round followed.
    expect(t.find.run).not.toHaveBeenCalled()
    expect(t.sent).toHaveLength(1)
  })

  it('lets the next question go while the stopped one finishes', async () => {
    const t = live(paidTurn(), 2)
    t.chat.send('q1')
    await t.showing('Half')
    t.chat.stop()
    await vi.waitFor(() => expect(t.chat.get().busy).toBe(false))
    t.chat.send('q2')
    await vi.waitFor(() => expect(t.sent).toHaveLength(2))
    await vi.waitFor(() => expect(t.chat.get().busy).toBe(false))
    expect(t.chat.get().turns[1].result?.text).toBe('next')
    expect(t.chat.get().paying).toBe(true)
    t.more.resolve()
    await vi.waitFor(() => expect(t.chat.get().paying).toBe(false))
    expect(t.chat.get().turns[0].result?.costMicroUsdc).toBe(700)
  })

  it('cancels an answer that has not paid yet', async () => {
    const t = live(paidTurn(), 0)
    t.chat.send('q')
    await vi.waitFor(() => expect(t.signals).toHaveLength(1))
    t.chat.stop()
    expect(t.signals[0]?.aborted).toBe(true)
    await vi.waitFor(() => expect(t.chat.get().busy).toBe(false))
    expect(t.chat.get().turns[0].result).toMatchObject({
      ended: 'stopped',
      costMicroUsdc: 0,
    })
    t.more.resolve()
    await vi.waitFor(() => expect(t.chat.get().paying).toBe(false))
    expect(t.chat.get().turns[0].result?.costMicroUsdc).toBe(0)
  })

  it('clear empties the conversation at once, and the paid turn still finishes and pays', async () => {
    const t = live(paidTurn(), 2)
    t.chat.send('q')
    await t.showing('Half')
    t.chat.clear()
    expect(t.chat.get()).toEqual({ turns: [], busy: false, paying: true })
    expect(t.signals[0]?.aborted).toBe(false)
    const idle = t.chat.idle()
    t.more.resolve()
    await idle
    expect(t.chat.get()).toEqual({ turns: [], busy: false, paying: false })
    expect(t.onSettled).toHaveBeenCalledTimes(1)
  })

  it('abort cuts the stream, for teardown', async () => {
    const t = live(paidTurn(), 2)
    t.chat.send('q')
    await t.showing('Half')
    t.chat.abort()
    expect(t.signals[0]?.aborted).toBe(true)
    t.more.resolve()
    await t.chat.idle()
    expect(t.chat.get().turns[0].result?.costMicroUsdc).toBeNull()
  })
})
