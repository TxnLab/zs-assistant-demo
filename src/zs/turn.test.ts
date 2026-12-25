import { ZsError } from '@txnlab/zerosignal'

import {
  OPEN_LANDS_MS,
  POLL_MS,
  SETTLE_WAIT_MS,
  SLOTS_FULL_RETRIES,
  SlotsHeldError,
} from './slots'
import {
  MODEL,
  call,
  cite,
  committed,
  deferred,
  done,
  fakeClient,
  paidAnswer,
  reasoning,
  receipt,
  slotsFull,
  text,
  usage,
  webStatus,
} from './testing'
import { ask, historyEntry, responsesInput } from './turn'
import type { ChatMessage } from './types'

const messages: ChatMessage[] = [
  { role: 'system', content: 'Be brief.' },
  { role: 'user', content: 'Hi' },
]

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ask', () => {
  it('collects the text and links citations that arrive across deltas', async () => {
    const { client } = fakeClient([
      {
        events: [
          committed(),
          cite('https://a.example/', 'A'),
          text('Rent rose [', 'msg1'),
          text('1]. ', 'msg1'),
          cite('https://b.example/', 'B'),
          text('So did food [2].', 'msg1'),
          receipt(1000),
          done(),
        ],
      },
    ])
    const answer = await ask(client, { model: MODEL, messages })
    expect(answer.text).toBe(
      'Rent rose [¹](<https://a.example/>). So did food [²](<https://b.example/>).',
    )
    expect(answer.citations.map((c) => c.title)).toEqual(['A', 'B'])
    expect(answer.error).toBeNull()
    expect(answer.empty).toBe(false)
  })

  it('separates text from two output items with a blank line', async () => {
    const { client } = fakeClient([
      { events: [text('Looking.', 'm1'), text('Found it.', 'm2'), done()] },
    ])
    expect((await ask(client, { model: MODEL, messages })).text).toBe(
      'Looking.\n\nFound it.',
    )
  })

  it('assembles a function call from its pieces', async () => {
    const { client } = fakeClient([
      {
        events: [
          call('c1', 'find', '{"que'),
          call('c1', '', 'ry":"co'),
          call('c1', 'find', 'ffee"}'),
          call('c2', 'total', '{}'),
          done(),
        ],
      },
    ])
    const answer = await ask(client, { model: MODEL, messages })
    expect(answer.toolCalls).toEqual([
      {
        id: 'c1',
        type: 'function',
        function: { name: 'find', arguments: '{"query":"coffee"}' },
      },
      {
        id: 'c2',
        type: 'function',
        function: { name: 'total', arguments: '{}' },
      },
    ])
    // Calling tools is not an empty answer.
    expect(answer.empty).toBe(false)
  })

  it('sends the conversation, the output limit and the function tools', async () => {
    const { client, sent } = fakeClient([paidAnswer('ok')])
    const tool = {
      name: 'find',
      description: 'Finds transactions.',
      parameters: { type: 'object' },
      label: () => 'finding',
      run: async () => '',
    }
    await ask(client, { model: MODEL, messages, tools: [tool] })
    const { body, request } = sent[0]
    expect(request.endpoint).toBe('/v1/responses')
    expect(body.model).toBe('test-model')
    expect(body.max_output_tokens).toBe(2000)
    expect(body.input).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
    ])
    expect(body.tools).toEqual([
      {
        type: 'function',
        name: 'find',
        description: 'Finds transactions.',
        parameters: { type: 'object' },
      },
    ])
    expect(body.tool_choice).toBe('auto')
    expect(request.admitNode).toBeTypeOf('function')
  })

  it('attaches web search, and never the page read, only when asked', async () => {
    const { client, sent } = fakeClient([paidAnswer('a'), paidAnswer('b')])
    await ask(client, { model: MODEL, messages })
    await ask(client, { model: MODEL, messages, web: true })
    // No tools at all: no tools key, and no tool_choice either.
    expect(sent[0].body.tools).toBeUndefined()
    expect(sent[0].body.tool_choice).toBeUndefined()
    expect(sent[1].body.tools).toEqual([{ type: 'zs_web_search' }])
  })

  it('reports web activity, replacing a call’s news by its id', async () => {
    const { client } = fakeClient([
      {
        events: [
          webStatus('w1', 'zs_web_search', 'in_progress', {
            query: 'cpi  news',
          }),
          webStatus('w1', 'zs_web_search', 'completed', { query: 'cpi  news' }),
          webStatus('w2', 'zs_web_search', 'in_progress', null),
          webStatus('w3', 'zs_web_read', 'completed', {
            url: 'https://bls.gov/cpi',
          }),
          done(),
        ],
      },
    ])
    const seen: number[] = []
    const answer = await ask(client, {
      model: MODEL,
      messages,
      web: true,
      onProgress: (p) => seen.push(p.web.length),
    })
    expect(answer.web).toEqual([
      {
        id: 'w1',
        kind: 'web',
        state: 'done',
        label: 'Searched the web for “cpi news”',
      },
      {
        id: 'w2',
        kind: 'web',
        state: 'running',
        label: 'Searching the web',
      },
      // A tool this app never offers is named, and nothing it carries is
      // linked.
      { id: 'w3', kind: 'web', state: 'done', label: 'Ran zs_web_read' },
    ])
    expect(seen).toContain(1)
  })

  it('reports progress as new objects, through each status', async () => {
    const { client } = fakeClient([
      { events: [committed(), reasoning('hm'), text('A'), text('B'), done()] },
    ])
    const seen: { status: string; text: string }[] = []
    await ask(client, {
      model: MODEL,
      messages,
      onProgress: (p) => seen.push(p),
    })
    expect(seen.map((p) => p.status)).toEqual([
      'finding-node',
      'waiting',
      'thinking',
      'answering',
      'answering',
    ])
    expect(seen.at(-1)?.text).toBe('AB')
    expect(new Set(seen).size).toBe(seen.length)
  })

  describe('cost', () => {
    it('adds the protocol fee, rounded down as the escrow does', async () => {
      const { client } = fakeClient([
        {
          events: [
            committed(),
            text('x'),
            receipt(1999, { feeBps: 50 }),
            done(),
          ],
        },
      ])
      // 1999 × 50 / 10,000 = 9.995: the fee is 9, not 10.
      expect((await ask(client, { model: MODEL, messages })).cost).toBe(2008)
    })

    it('takes token counts from the receipt, and reasoning from usage', async () => {
      const { client } = fakeClient([
        {
          events: [
            committed(),
            text('x'),
            usage(7),
            receipt(10, { input: 300, output: 40 }),
            done(),
          ],
        },
      ])
      expect((await ask(client, { model: MODEL, messages })).tokens).toEqual({
        input: 300,
        output: 40,
        reasoning: 7,
      })
    })

    it('is unknown when the fee rate is', async () => {
      const { client } = fakeClient([
        {
          events: [
            committed(),
            text('x'),
            receipt(10, { feeBpsKnown: false }),
            done(),
          ],
        },
      ])
      expect((await ask(client, { model: MODEL, messages })).cost).toBeNull()
    })

    it('is unknown for a paid turn with no receipt, and 0 for one that never paid', async () => {
      const broke = new ZsError({
        kind: 'interrupted',
        code: 'stream_interrupted',
        message: '',
        paid: true,
      })
      const refused = new ZsError({
        kind: 'no_route',
        code: 'no_operator',
        message: '',
      })
      const { client } = fakeClient([
        { events: [committed(), text('half')], error: broke },
        { error: refused },
      ])
      const paid = await ask(client, { model: MODEL, messages })
      expect(paid.cost).toBeNull()
      expect(paid.text).toBe('half')
      expect(paid.error).toBe(broke)
      const unpaid = await ask(client, { model: MODEL, messages })
      expect(unpaid.cost).toBe(0)
      expect(unpaid.error).toBe(refused)
    })

    it('is unknown for a paid error that came without payment.committed', async () => {
      const broke = new ZsError({
        kind: 'operator_fault',
        code: 'node_fault',
        message: '',
        paid: true,
      })
      const { client } = fakeClient([{ error: broke }])
      const answer = await ask(client, { model: MODEL, messages })
      expect(answer.cost).toBeNull()
      expect(answer.error).toBe(broke)
    })

    it('is unknown when the receipt fails its check', async () => {
      const { client } = fakeClient([
        {
          events: [
            committed(),
            text('x'),
            { type: 'receipt.violated', violation: 'amount', protestTxId: 'p' },
            done(),
          ],
        },
      ])
      const answer = await ask(client, { model: MODEL, messages })
      expect(answer.violated).toBe(true)
      expect(answer.cost).toBeNull()
    })
  })

  it('says when the answer was cut off at its limit, or empty', async () => {
    const { client } = fakeClient([
      { events: [text('Part'), done('', 'max_output_tokens')] },
      { events: [reasoning('…'), done()] },
    ])
    expect((await ask(client, { model: MODEL, messages })).truncated).toBe(true)
    expect((await ask(client, { model: MODEL, messages })).empty).toBe(true)
  })

  it('never throws: a turn that throws comes back as its error', async () => {
    const boom = new Error('boom')
    const { client } = fakeClient([{ events: [text('so far')], error: boom }])
    const answer = await ask(client, { model: MODEL, messages })
    expect(answer.error).toBe(boom)
    expect(answer.text).toBe('so far')
    await expect(answer.settled).resolves.toEqual({ cost: 0, tokens: null })
  })

  it('counts a turn paid only when its open has a transaction id', async () => {
    const broke = new ZsError({
      kind: 'interrupted',
      code: 'stream_interrupted',
      message: '',
    })
    const { client } = fakeClient([
      {
        events: [
          { type: 'payment.committed', ticketId: 't', openTxId: '' } as never,
          text('free'),
        ],
        error: broke,
      },
    ])
    expect((await ask(client, { model: MODEL, messages })).cost).toBe(0)
  })

  it('hands the gate the turn’s payment, so a paid ticket stops counting once it has landed', async () => {
    vi.useFakeTimers()
    // The chain shows the first turn's ticket, whose settle never returns.
    const { client, sent } = fakeClient(
      [{ ...paidAnswer('1'), settle: new Promise(() => {}) }, paidAnswer('2')],
      2,
      {
        readCount: async () => ({ open: 1, allowed: 2 }),
        freeAt: async () => null,
      },
    )
    await ask(client, { model: MODEL, messages })
    // A second ticket would not fit beside it and the first turn too, until
    // the first is known to be on chain.
    const second = ask(client, { model: MODEL, messages })
    await vi.advanceTimersByTimeAsync(OPEN_LANDS_MS - POLL_MS)
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(sent).toHaveLength(2)
    expect((await second).text).toBe('2')
  })

  describe('Stop', () => {
    it('that lands before the turn is built cancels it unsent', async () => {
      const stop = new AbortController()
      const { client, signals } = fakeClient([paidAnswer('no')], 2, {
        // The gate's read returns as Stop lands.
        readCount: async () => {
          stop.abort()
          return { open: 0, allowed: 2 }
        },
        freeAt: async () => null,
      })
      const answer = await ask(client, {
        model: MODEL,
        messages,
        signal: stop.signal,
      })
      expect(signals[0]?.aborted).toBe(true)
      expect(answer.error).toBe(stop.signal.reason)
      expect(answer.cost).toBe(0)
    })

    it('an already-cut signal cuts the stream from the start', async () => {
      const { client, signals } = fakeClient([paidAnswer('no')])
      const answer = await ask(client, {
        model: MODEL,
        messages,
        cut: AbortSignal.abort(),
      })
      expect(signals[0]?.aborted).toBe(true)
      expect(answer.text).toBe('')
      expect(answer.error).toBeInstanceOf(ZsError)
    })

    it('twice, then a third question while both are read, waits for them rather than failing', async () => {
      vi.useFakeTimers()
      let open = 0
      const moreA = deferred()
      const moreB = deferred()
      const stopped = (more: Promise<void>) => ({
        events: [committed(), text('Half'), receipt(5), done()],
        hold: { at: 2, until: more },
      })
      const { client, sent } = fakeClient(
        [stopped(moreA.promise), stopped(moreB.promise), paidAnswer('third')],
        2,
        {
          readCount: async () => ({ open, allowed: 2 }),
          freeAt: async () => Date.now() + 3e6,
        },
      )
      const stopAndAsk = async () => {
        const stop = new AbortController()
        const pending = ask(client, {
          model: MODEL,
          messages,
          signal: stop.signal,
          onProgress: (p) => p.text && stop.abort(),
        })
        await vi.advanceTimersByTimeAsync(OPEN_LANDS_MS)
        return pending
      }
      await stopAndAsk()
      open = 1
      await stopAndAsk()
      open = 2
      expect(sent).toHaveLength(2)

      const third = ask(client, { model: MODEL, messages })
      await vi.advanceTimersByTimeAsync(3 * SETTLE_WAIT_MS)
      expect(sent).toHaveLength(2)
      // Not failed: both stopped turns are still being read.
      let failed = false
      void third.then((a) => (failed = a.error !== null))
      await vi.advanceTimersByTimeAsync(0)
      expect(failed).toBe(false)

      // A's stream ends; it settles; its ticket closes.
      moreA.resolve()
      open = 1
      await vi.advanceTimersByTimeAsync(POLL_MS)
      const answer = await third
      expect(answer.error).toBeNull()
      expect(answer.text).toBe('third')
      moreB.resolve()
    })

    it('after payment ends the answer at once and reads the paid stream to its end', async () => {
      const stop = new AbortController()
      const more = deferred()
      const { client, signals } = fakeClient([
        {
          events: [
            committed(),
            text('One. '),
            text('Two.'),
            receipt(5),
            done(),
          ],
          hold: { at: 2, until: more.promise },
        },
      ])
      const progress = vi.fn()
      const pending = ask(client, {
        model: MODEL,
        messages,
        signal: stop.signal,
        onProgress: progress,
      })
      await vi.waitFor(() =>
        expect(progress).toHaveBeenLastCalledWith(
          expect.objectContaining({ text: 'One. ' }),
        ),
      )
      stop.abort()
      // The stream is still held, and the answer is back.
      const answer = await pending
      expect(answer.text).toBe('One. ')
      expect(answer.error).toBe(stop.signal.reason)
      expect(answer.cost).toBeNull()
      expect(answer.toolCalls).toEqual([])
      expect(signals[0]?.aborted).toBe(false)
      const calls = progress.mock.calls.length
      more.resolve()
      expect(await answer.settled).toEqual({
        cost: 5,
        tokens: { input: 100, output: 10, reasoning: 0 },
      })
      // Nothing more is shown for an answer that ended.
      expect(progress).toHaveBeenCalledTimes(calls)
      expect(console.warn).not.toHaveBeenCalled()
    })

    it('before payment cancels the stream: nothing is at stake', async () => {
      const stop = new AbortController()
      const go = deferred()
      const { client, signals } = fakeClient([
        {
          events: [committed(), text('x'), receipt(5), done()],
          hold: { at: 0, until: go.promise },
        },
      ])
      const pending = ask(client, {
        model: MODEL,
        messages,
        signal: stop.signal,
      })
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      stop.abort()
      expect(signals[0]?.aborted).toBe(true)
      const answer = await pending
      expect(answer.cost).toBe(0)
      expect(answer.text).toBe('')
      go.resolve()
      expect(await answer.settled).toEqual({ cost: 0, tokens: null })
      expect(console.warn).not.toHaveBeenCalled()
    })

    it('keeps the slot until the stopped turn’s payment is sent', async () => {
      const stop = new AbortController()
      const more = deferred()
      const { client, sent } = fakeClient(
        [
          {
            events: [committed(), text('Half'), receipt(5), done()],
            hold: { at: 2, until: more.promise },
          },
          paidAnswer('next'),
        ],
        1,
      )
      await ask(client, {
        model: MODEL,
        messages,
        signal: stop.signal,
        onProgress: (p) => p.text && stop.abort(),
      })
      const statuses: string[] = []
      const next = ask(client, {
        model: MODEL,
        messages,
        onProgress: (p) => statuses.push(p.status),
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(sent).toHaveLength(1)
      expect(statuses).toEqual(['settling'])
      more.resolve()
      expect((await next).text).toBe('next')
    })

    it('cut aborts the stream even once paid', async () => {
      const stop = new AbortController()
      const cut = new AbortController()
      const more = deferred()
      const { client, signals } = fakeClient([
        {
          events: [committed(), text('Half'), receipt(5), done()],
          hold: { at: 2, until: more.promise },
        },
      ])
      const answer = await ask(client, {
        model: MODEL,
        messages,
        signal: stop.signal,
        cut: cut.signal,
        onProgress: (p) => p.text && stop.abort(),
      })
      expect(signals[0]?.aborted).toBe(false)
      cut.abort()
      expect(signals[0]?.aborted).toBe(true)
      more.resolve()
      // Cut before its receipt: what it cost is the escrow's to settle.
      expect(await answer.settled).toEqual({ cost: null, tokens: null })
    })
  })

  describe('when every ticket slot is held', () => {
    it('sends the turn again once the error’s retryAfter has passed', async () => {
      vi.useFakeTimers()
      const { client, sent } = fakeClient([
        { error: slotsFull(2000) },
        paidAnswer('ok'),
      ])
      const pending = ask(client, { model: MODEL, messages })
      await vi.advanceTimersByTimeAsync(1999)
      expect(sent).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      const answer = await pending
      expect(sent).toHaveLength(2)
      expect(answer.text).toBe('ok')
      expect(answer.error).toBeNull()
    })

    it(`gives up after ${SLOTS_FULL_RETRIES} retries`, async () => {
      const turns = Array.from({ length: SLOTS_FULL_RETRIES + 2 }, () => ({
        error: slotsFull(1),
      }))
      const { client, sent } = fakeClient(turns)
      const answer = await ask(client, { model: MODEL, messages })
      expect(sent).toHaveLength(SLOTS_FULL_RETRIES + 1)
      expect((answer.error as ZsError).code).toBe('grant_key_too_many_tickets')
    })

    it('costs nothing, though the refusal says paid, even after payment.committed', async () => {
      const turns = Array.from({ length: SLOTS_FULL_RETRIES + 1 }, () => ({
        events: [committed()],
        error: slotsFull(1),
      }))
      const { client } = fakeClient(turns)
      const answer = await ask(client, { model: MODEL, messages })
      expect(answer.cost).toBe(0)
      expect(await answer.settled).toEqual({ cost: 0, tokens: null })
    })

    it('succeeds on the last retry', async () => {
      const turns = [
        ...Array.from({ length: SLOTS_FULL_RETRIES }, () => ({
          error: slotsFull(1),
        })),
        paidAnswer('finally'),
      ]
      const { client } = fakeClient(turns)
      expect((await ask(client, { model: MODEL, messages })).text).toBe(
        'finally',
      )
    })

    it('does not retry another busy error', async () => {
      const busy = new ZsError({
        kind: 'busy',
        code: 'operators_busy',
        message: '',
      })
      const { client, sent } = fakeClient([{ error: busy }, paidAnswer('no')])
      expect((await ask(client, { model: MODEL, messages })).error).toBe(busy)
      expect(sent).toHaveLength(1)
    })

    it('stops waiting to retry when the signal aborts', async () => {
      const stop = new AbortController()
      const { client, sent } = fakeClient([
        { error: slotsFull(60_000) },
        paidAnswer('no'),
      ])
      const pending = ask(client, {
        model: MODEL,
        messages,
        signal: stop.signal,
      })
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      stop.abort()
      expect((await pending).error).toBeInstanceOf(ZsError)
      expect(sent).toHaveLength(1)
    })
  })

  describe('ticket slots', () => {
    it('opens a third turn only once one of two earlier ones settles', async () => {
      const first = deferred()
      const { client, sent } = fakeClient([
        { ...paidAnswer('1'), settle: first.promise },
        { ...paidAnswer('2'), settle: new Promise(() => {}) },
        paidAnswer('3'),
      ])
      await ask(client, { model: MODEL, messages })
      await ask(client, { model: MODEL, messages })
      const statuses: string[] = []
      const third = ask(client, {
        model: MODEL,
        messages,
        onProgress: (p) => statuses.push(p.status),
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(sent).toHaveLength(2)
      expect(statuses).toEqual(['settling'])
      first.resolve()
      expect((await third).text).toBe('3')
    })

    it('does not count a turn that failed before paying', async () => {
      const refused = new ZsError({
        kind: 'no_route',
        code: 'no_operator',
        message: '',
      })
      const { client, sent } = fakeClient([
        { error: refused },
        { ...paidAnswer('2'), settle: new Promise(() => {}) },
        paidAnswer('3'),
      ])
      await ask(client, { model: MODEL, messages })
      await ask(client, { model: MODEL, messages })
      expect((await ask(client, { model: MODEL, messages })).text).toBe('3')
      expect(sent).toHaveLength(3)
    })

    it('fails with SlotsHeldError, sending nothing, when earlier tickets hold every slot on chain', async () => {
      vi.useFakeTimers()
      const freeAt = Date.now() + 3_600_000
      const { client, sent } = fakeClient([paidAnswer('no')], 2, {
        readCount: async () => ({ open: 2, allowed: 2 }),
        freeAt: async () => freeAt,
      })
      const statuses: string[] = []
      const pending = ask(client, {
        model: MODEL,
        messages,
        onProgress: (p) => statuses.push(p.status),
      })
      await vi.advanceTimersByTimeAsync(SETTLE_WAIT_MS + POLL_MS)
      const answer = await pending
      expect(answer.error).toBeInstanceOf(SlotsHeldError)
      expect((answer.error as SlotsHeldError).freeAt).toBe(freeAt)
      expect(answer.cost).toBe(0)
      expect(statuses).toEqual(['settling'])
      expect(sent).toHaveLength(0)
    })

    it('goes ahead when the chain says a slot is free, whatever an earlier page did', async () => {
      const { client, sent } = fakeClient([paidAnswer('yes')], 2, {
        readCount: async () => ({ open: 1, allowed: 2 }),
        freeAt: async () => null,
      })
      expect((await ask(client, { model: MODEL, messages })).text).toBe('yes')
      expect(sent).toHaveLength(1)
    })

    it('returns the abort, unsent, when stopped while waiting for a slot', async () => {
      const { client, sent } = fakeClient(
        [
          { ...paidAnswer('1'), settle: new Promise(() => {}) },
          paidAnswer('2'),
        ],
        1,
      )
      await ask(client, { model: MODEL, messages })
      const stop = new AbortController()
      const pending = ask(client, {
        model: MODEL,
        messages,
        signal: stop.signal,
      })
      stop.abort()
      const answer = await pending
      expect((answer.error as Error).name).toBe('AbortError')
      expect(answer.cost).toBe(0)
      expect(sent).toHaveLength(1)
    })
  })
})

describe('responsesInput', () => {
  it('spells an assistant turn, its calls and their results as items', () => {
    expect(
      responsesInput([
        { role: 'user', content: 'Q' },
        {
          role: 'assistant',
          content: 'Let me look.',
          tool_calls: [
            {
              id: 'c1',
              type: 'function',
              function: { name: 'find', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'c1', content: '3 rows' },
        { role: 'assistant', content: '', tool_calls: [] },
      ]),
    ).toEqual([
      { role: 'user', content: 'Q' },
      {
        type: 'message',
        role: 'assistant',
        id: 'msg_1',
        status: 'completed',
        content: [
          { type: 'output_text', text: 'Let me look.', annotations: [] },
        ],
      },
      { type: 'function_call', call_id: 'c1', name: 'find', arguments: '{}' },
      { type: 'function_call_output', call_id: 'c1', output: '3 rows' },
    ])
  })
})

describe('historyEntry', () => {
  it('keeps the text, without citation links', () => {
    expect(historyEntry({ text: 'Up 3% [¹](<https://a.example/>).' })).toEqual({
      role: 'assistant',
      content: 'Up 3%.',
    })
    expect(historyEntry({ text: '  ' })).toBeNull()
  })
})
