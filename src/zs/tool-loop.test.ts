import { ZsError } from '@txnlab/zerosignal'

import {
  MODEL,
  call,
  cite,
  committed,
  deferred,
  done,
  fakeClient,
  paidAnswer,
  paidCalls,
  receipt,
  text,
  webStatus,
} from './testing'
import {
  MAX_CALLS_PER_ROUND,
  MAX_ROUNDS,
  type Progress,
  askWithTools,
} from './tool-loop'
import type { ChatMessage, Tool } from './types'

const messages: ChatMessage[] = [
  { role: 'user', content: 'Coffee this month?' },
]

function tool(
  name: string,
  run: Tool['run'] = async () => `${name} result`,
): Tool {
  return {
    name,
    description: `The ${name} tool.`,
    parameters: { type: 'object' },
    label: (args) => `${name} ${JSON.stringify(args)}`,
    run: vi.fn(run),
  }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('askWithTools', () => {
  it('answers in one round when no tool is called', async () => {
    const { client, sent } = fakeClient([paidAnswer('None.')])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
    })
    expect(answer.text).toBe('None.')
    expect(answer.ended).toBe('answered')
    expect(sent).toHaveLength(1)
  })

  it('runs three rounds, feeding calls and results back as items', async () => {
    const find = tool('find')
    const total = tool('total')
    const { client, sent } = fakeClient([
      paidCalls([['c1', 'find', '{"q":"coffee"}']], 100),
      {
        events: [
          committed(),
          text('Found some.'),
          call('c2', 'total', '{}'),
          call('c3', 'find', '{"q":"tea"}'),
          receipt(200),
          done(),
        ],
      },
      paidAnswer('You spent $40.', 300),
    ])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [find, total],
    })

    expect(sent).toHaveLength(3)
    expect(sent[1].body.input).toEqual([
      { role: 'user', content: 'Coffee this month?' },
      {
        type: 'function_call',
        call_id: 'c1',
        name: 'find',
        arguments: '{"q":"coffee"}',
      },
      { type: 'function_call_output', call_id: 'c1', output: 'find result' },
    ])
    expect(sent[2].body.input.slice(3)).toEqual([
      {
        type: 'message',
        role: 'assistant',
        id: 'msg_3',
        status: 'completed',
        content: [
          { type: 'output_text', text: 'Found some.', annotations: [] },
        ],
      },
      { type: 'function_call', call_id: 'c2', name: 'total', arguments: '{}' },
      {
        type: 'function_call',
        call_id: 'c3',
        name: 'find',
        arguments: '{"q":"tea"}',
      },
      { type: 'function_call_output', call_id: 'c2', output: 'total result' },
      { type: 'function_call_output', call_id: 'c3', output: 'find result' },
    ])
    expect(sent.every((s) => s.body.tool_choice === 'auto')).toBe(true)
    expect(find.run).toHaveBeenCalledWith({ q: 'coffee' }, undefined)

    // A round's text and the final answer, together.
    expect(answer.text).toBe('Found some.\n\nYou spent $40.')
    expect(answer.cost).toBe(600)
    expect(answer.tokens).toEqual({ input: 300, output: 30, reasoning: 0 })
    expect(answer.lookups.map((l) => [l.name, l.ok])).toEqual([
      ['find', true],
      ['total', true],
      ['find', true],
    ])
    expect(answer.activity.map((a) => [a.kind, a.state])).toEqual([
      ['tool', 'done'],
      ['tool', 'done'],
      ['tool', 'done'],
    ])
    expect(answer.ended).toBe('answered')
  })

  it(`makes the model answer after ${MAX_ROUNDS} rounds, tools still described`, async () => {
    const rounds = Array.from({ length: MAX_ROUNDS }, (_, n) =>
      paidCalls([[`c${n}`, 'find', '{}']]),
    )
    const { client, sent } = fakeClient([...rounds, paidAnswer('Enough.')])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
      web: true,
    })
    expect(sent).toHaveLength(MAX_ROUNDS + 1)
    expect(
      sent.slice(0, MAX_ROUNDS).every((s) => s.body.tool_choice === 'auto'),
    ).toBe(true)
    const last = sent[MAX_ROUNDS].body
    expect(last.tool_choice).toBe('none')
    expect(last.tools?.map((t) => t.name ?? t.type)).toEqual(['find'])
    expect(
      sent[MAX_ROUNDS - 1].body.tools?.map((t) => t.name ?? t.type),
    ).toEqual(['find', 'zs_web_search'])
    expect(answer.text).toBe('Enough.')
    expect(answer.ended).toBe('round-limit')
  })

  it('ignores calls in the forced round', async () => {
    const rounds = Array.from({ length: MAX_ROUNDS + 1 }, (_, n) =>
      paidCalls([[`c${n}`, 'find', '{}']]),
    )
    const find = tool('find')
    const { client } = fakeClient(rounds)
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [find],
    })
    expect(find.run).toHaveBeenCalledTimes(MAX_ROUNDS)
    expect(answer.ended).toBe('round-limit')
    expect(answer.empty).toBe(true)
  })

  describe('tells the model, never crashes, when', () => {
    async function resultsFor(
      calls: [string, string, string][],
      tools: Tool[],
    ) {
      const { client, sent } = fakeClient([paidCalls(calls), paidAnswer('ok')])
      const answer = await askWithTools(client, {
        model: MODEL,
        messages,
        tools,
      })
      const outputs = (
        sent[1].body.input as { type?: string; output?: string }[]
      )
        .filter((i) => i.type === 'function_call_output')
        .map((i) => i.output)
      return { answer, outputs }
    }

    it('the tool does not exist', async () => {
      const { outputs, answer } = await resultsFor(
        [['c1', 'nope', '{}']],
        [tool('find')],
      )
      expect(outputs).toEqual([
        'Not run: there is no tool named "nope". The tools are: find.',
      ])
      expect(answer.lookups).toEqual([])
    })

    it('the arguments are not JSON, or not an object', async () => {
      const find = tool('find')
      const { outputs } = await resultsFor(
        [
          ['c1', 'find', '{"q":'],
          ['c2', 'find', '[1]'],
        ],
        [find],
      )
      expect(outputs).toEqual([
        'Not run: the arguments were not a JSON object.',
        'Not run: the arguments were not a JSON object.',
      ])
      expect(find.run).not.toHaveBeenCalled()
      expect(console.warn).toHaveBeenCalledWith(
        'Tool find not run: arguments not a JSON object:',
        '{"q":',
      )
    })

    it('the tool throws', async () => {
      const find = tool('find', async () => {
        throw new Error('database\n locked')
      })
      const { outputs, answer } = await resultsFor(
        [['c1', 'find', '{}']],
        [find],
      )
      expect(outputs).toEqual(['The tool failed: database locked'])
      expect(answer.lookups[0].ok).toBe(false)
      expect(answer.activity[0].state).toBe('failed')
      expect(answer.text).toBe('ok')
    })

    it('the tool refuses its arguments: failed, logged with them, the reason whole', async () => {
      const why = `Not run: category must be one of ${'Category, '.repeat(20)}or uncategorised; got "Pets".`
      const refusal = new Error(why)
      const find = tool('find', async () => {
        throw refusal
      })
      const { outputs, answer } = await resultsFor(
        [['c1', 'find', '{"category":"Pets"}']],
        [find],
      )
      expect(outputs).toEqual([`The tool failed: ${why}`])
      expect(answer.lookups[0]).toMatchObject({ ok: false })
      expect(answer.activity[0].state).toBe('failed')
      expect(console.warn).toHaveBeenCalledWith(
        'Tool find failed:',
        { category: 'Pets' },
        refusal,
      )
    })

    it(`a round calls more than ${MAX_CALLS_PER_ROUND}`, async () => {
      const find = tool('find')
      const calls = Array.from(
        { length: MAX_CALLS_PER_ROUND + 1 },
        (_, n): [string, string, string] => [`c${n}`, 'find', '{}'],
      )
      const { outputs } = await resultsFor(calls, [find])
      expect(find.run).toHaveBeenCalledTimes(MAX_CALLS_PER_ROUND)
      expect(outputs).toHaveLength(MAX_CALLS_PER_ROUND + 1)
      expect(outputs.at(-2)).toBe('find result')
      expect(outputs.at(-1)).toMatch(/^Not run: at most 8 calls/)
    })
  })

  it('waits as long as a tool takes: no timeout around run', async () => {
    vi.useFakeTimers()
    const approval = deferred<string>()
    const change = tool('recategorize', () => approval.promise)
    const { client, sent } = fakeClient([
      paidCalls([['c1', 'recategorize', '{}']]),
      paidAnswer('Done.'),
    ])
    const pending = askWithTools(client, {
      model: MODEL,
      messages,
      tools: [change],
    })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(sent).toHaveLength(1)
    approval.resolve('Approved and changed.')
    await vi.advanceTimersByTimeAsync(0)
    expect((await pending).text).toBe('Done.')
    vi.useRealTimers()
  })

  it('stops during a tool, even one that ignores its signal', async () => {
    const stop = new AbortController()
    const slow = tool('slow', () => new Promise(() => {}))
    const { client, sent } = fakeClient([
      paidCalls([['c1', 'slow', '{}']]),
      paidAnswer('no'),
    ])
    const pending = askWithTools(client, {
      model: MODEL,
      messages,
      tools: [slow],
      signal: stop.signal,
    })
    await vi.waitFor(() => expect(slow.run).toHaveBeenCalled())
    stop.abort()
    const answer = await pending
    expect(answer.ended).toBe('stopped')
    expect(sent).toHaveLength(1)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('starts no further tool after Stop during one of several', async () => {
    const stop = new AbortController()
    const slow = tool('slow', () => new Promise(() => {}))
    const next = tool('next')
    const { client, sent } = fakeClient([
      paidCalls([
        ['c1', 'slow', '{}'],
        ['c2', 'next', '{}'],
      ]),
      paidAnswer('no'),
    ])
    const pending = askWithTools(client, {
      model: MODEL,
      messages,
      tools: [slow, next],
      signal: stop.signal,
    })
    await vi.waitFor(() => expect(slow.run).toHaveBeenCalled())
    stop.abort()
    const answer = await pending
    expect(answer.ended).toBe('stopped')
    // The next call may be a change that asks the user to approve it: no
    // card may appear after Stop.
    expect(next.run).not.toHaveBeenCalled()
    expect(answer.activity.map((a) => a.label)).toEqual(['slow {}'])
    expect(sent).toHaveLength(1)
  })

  it('starts no tool when Stop lands between a turn and its tools', async () => {
    const stop = new AbortController()
    const find = tool('find')
    // The turn ends cleanly; Stop comes as its payment is handed over, after
    // its last event and before its calls run.
    const turn = {
      ...paidCalls([['c1', 'find', '{}']]),
      get settle() {
        stop.abort()
        return Promise.resolve()
      },
    }
    const { client, sent } = fakeClient([turn, paidAnswer('no')])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [find],
      signal: stop.signal,
    })
    expect(answer.ended).toBe('stopped')
    expect(answer.error).toBe(stop.signal.reason)
    expect(find.run).not.toHaveBeenCalled()
    expect(answer.lookups).toEqual([])
    expect(sent).toHaveLength(1)
  })

  it('carries on when the progress listener throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const find = tool('find')
    const { client } = fakeClient([
      paidCalls([['c1', 'find', '{}']]),
      paidAnswer('Done.'),
    ])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [find],
      onProgress: () => {
        throw new Error('render failed')
      },
    })
    expect(answer.ended).toBe('answered')
    expect(answer.text).toBe('Done.')
    expect(answer.cost).toBe(2000)
    expect(find.run).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalled()
  })

  it('stops mid-stream, keeping earlier rounds’ text and cost', async () => {
    const stop = new AbortController()
    const { client } = fakeClient([
      {
        events: [
          committed(),
          text('Checking.'),
          call('c1', 'find', '{}'),
          receipt(100),
          done(),
        ],
      },
      { events: [committed(), text('Half'), text(' more')] },
    ])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
      signal: stop.signal,
      onProgress: (p) => p.text.endsWith('Half') && stop.abort(),
    })
    expect(answer.ended).toBe('stopped')
    expect(answer.text).toBe('Checking.\n\nHalf')
    // The second round paid and has no receipt yet, nor ever will.
    expect(answer.cost).toBeNull()
    expect((await answer.settled).cost).toBeNull()
  })

  it('stops a paid round at once, reads it to its end in the background, and starts nothing it asked for', async () => {
    const stop = new AbortController()
    const more = deferred()
    const find = tool('find')
    const { client, sent, signals } = fakeClient([
      {
        events: [
          committed(),
          text('Let me'),
          call('c1', 'find', '{}'),
          receipt(300),
          done(),
        ],
        hold: { at: 2, until: more.promise },
      },
      paidAnswer('never'),
    ])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [find],
      signal: stop.signal,
      onProgress: (p) => p.text && stop.abort(),
    })
    expect(answer.ended).toBe('stopped')
    expect(answer.text).toBe('Let me')
    expect(answer.cost).toBeNull()
    expect(signals[0]?.aborted).toBe(false)
    more.resolve()
    expect(await answer.settled).toEqual({
      cost: 300,
      tokens: { input: 100, output: 10, reasoning: 0 },
    })
    expect(find.run).not.toHaveBeenCalled()
    expect(sent).toHaveLength(1)
  })

  it('ends on a failed turn, with what it had', async () => {
    const busy = new ZsError({
      kind: 'busy',
      code: 'operators_busy',
      message: '',
    })
    const { client } = fakeClient([
      paidCalls([['c1', 'find', '{}']], 100),
      { error: busy },
    ])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
    })
    expect(answer.ended).toBe('failed')
    expect(answer.error).toBe(busy)
    // The failed round never paid.
    expect(answer.cost).toBe(100)
    expect(answer.empty).toBe(false)
  })

  it('settles with no tokens when no round had a receipt', async () => {
    const { client } = fakeClient([{ events: [text('Free.'), done()] }])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
    })
    expect(await answer.settled).toEqual({ cost: 0, tokens: null })
  })

  it('sums cost as unknown once any paid round’s is', async () => {
    const { client } = fakeClient([
      {
        events: [
          committed(),
          call('c1', 'find', '{}'),
          receipt(100, { feeBpsKnown: false }),
          done(),
        ],
      },
      paidAnswer('ok', 50),
    ])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
    })
    expect(answer.cost).toBeNull()
    expect(answer.tokens).toEqual({ input: 200, output: 20, reasoning: 0 })
  })

  it('reports progress: new snapshots, activity in order across rounds', async () => {
    const { client } = fakeClient([
      {
        events: [
          committed(),
          webStatus('w1', 'zs_web_search', 'completed', { query: 'cpi' }),
          call('c1', 'find', '{}'),
          receipt(1),
          done(),
        ],
      },
      {
        events: [
          committed(),
          cite('https://a.example/'),
          text('Up [1].'),
          receipt(1),
          done(),
        ],
      },
    ])
    const seen: Progress[] = []
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
      web: true,
      onProgress: (p) => seen.push(p),
    })
    expect(new Set(seen).size).toBe(seen.length)
    expect(new Set(seen.map((p) => p.activity)).size).toBe(seen.length)
    expect(seen.some((p) => p.status === 'looking-up')).toBe(true)
    expect(seen.at(-1)?.activity.map((a) => a.kind)).toEqual(['web', 'tool'])
    expect(answer.activity.map((a) => [a.kind, a.label])).toEqual([
      ['web', 'Searched the web for “cpi”'],
      ['tool', 'find {}'],
    ])
    expect(answer.citations).toEqual([{ url: 'https://a.example/', title: '' }])
  })

  it('paces its rounds to the account’s two slots', async () => {
    const first = deferred()
    const { client, sent } = fakeClient([
      { ...paidCalls([['c1', 'find', '{}']]), settle: first.promise },
      { ...paidCalls([['c2', 'find', '{}']]), settle: new Promise(() => {}) },
      paidAnswer('ok'),
    ])
    const pending = askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
    })
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    await new Promise((r) => setTimeout(r, 20))
    expect(sent).toHaveLength(2)
    first.resolve()
    expect((await pending).text).toBe('ok')
    expect(sent).toHaveLength(3)
  })

  it('settles once every round’s payment is sent', async () => {
    const second = deferred()
    const { client } = fakeClient([
      paidCalls([['c1', 'find', '{}']]),
      { ...paidAnswer('ok'), settle: second.promise },
    ])
    const answer = await askWithTools(client, {
      model: MODEL,
      messages,
      tools: [tool('find')],
    })
    let settled = false
    void answer.settled.then(() => (settled = true))
    await new Promise((r) => setTimeout(r, 0))
    expect(settled).toBe(false)
    second.resolve()
    expect(await answer.settled).toEqual({
      cost: 2000,
      tokens: { input: 200, output: 20, reasoning: 0 },
    })
  })
})
