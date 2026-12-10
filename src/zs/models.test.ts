import type { Client, ModelCapacity } from '@txnlab/zerosignal'

import {
  type AssistantModel,
  FAIR_PRICE_FACTOR,
  MAX_OUTPUT_TOKENS,
  MIN_CONTEXT_WINDOW,
  PICKER_SIZE,
  REASONING_MAX_OUTPUT_TOKENS,
  admitsNode,
  assistantModels,
  loadModels,
  maxOutputFor,
} from './models'

type Group = Parameters<typeof assistantModels>[0][number]

function group(
  id: string,
  details: Partial<NonNullable<Group['details']>> = {},
  members = [id],
): Group {
  return {
    id,
    members,
    details: {
      id,
      input_rate_usd_per_1m: 1,
      output_rate_usd_per_1m: 2,
      context_window: 128_000,
      tool_use: true,
      output_modalities: ['text'],
      ...details,
    },
  }
}

describe('assistantModels', () => {
  it('keeps text models that use tools, with a big enough window, sold by someone', () => {
    const ids = assistantModels([
      group('ok'),
      group('pictures', { output_modalities: ['image'] }),
      group('no-tools', { tool_use: false }),
      group('tools-unknown', { tool_use: undefined }),
      group('small', { context_window: MIN_CONTEXT_WINDOW - 1 }),
      group('just-fits', { context_window: MIN_CONTEXT_WINDOW }),
      group('free-only', {
        input_rate_usd_per_1m: 0,
        output_rate_usd_per_1m: 0,
      }),
      group('output-priced', { input_rate_usd_per_1m: 0 }),
      group('unsuited', { tags: ['abliterated'] }),
      { id: 'no-details', members: ['no-details'], details: undefined },
    ]).map((m) => m.id)
    expect(ids.sort()).toEqual(['just-fits', 'ok', 'output-priced'])
  })

  it('orders preferred models first, then the cheapest', () => {
    const ids = assistantModels([
      group('dear', { input_rate_usd_per_1m: 5 }),
      group('cheap', { input_rate_usd_per_1m: 0.1 }),
      group('grok-4.7', { input_rate_usd_per_1m: 9 }),
      // Preferred by a member's spelling.
      group('zai/glm', { input_rate_usd_per_1m: 9 }, [
        'glm-5.3-flashx',
        'zai/glm',
      ]),
    ]).map((m) => m.id)
    expect(ids).toEqual(['zai/glm', 'grok-4.7', 'cheap', 'dear'])
  })

  it('carries what the picker and the turn need', () => {
    expect(
      assistantModels([
        group('r', { reasoning: { supported: true }, max_output_tokens: 4000 }),
      ]),
    ).toEqual([
      {
        id: 'r',
        members: ['r'],
        inputUsdPer1m: 1,
        outputUsdPer1m: 2,
        contextWindow: 128_000,
        maxOutputTokens: 4000,
        reasoning: true,
      },
    ])
  })
})

describe('loadModels', () => {
  it(`offers at most ${PICKER_SIZE}, the best first as the default`, async () => {
    const groups = Array.from({ length: PICKER_SIZE + 2 }, (_, n) =>
      group(`m${n}`, { input_rate_usd_per_1m: 10 - n }),
    )
    const client = { modelGroups: async () => groups } as unknown as Client
    const { choices, default: best } = await loadModels(client)
    expect(choices).toHaveLength(PICKER_SIZE)
    expect(best?.id).toBe(`m${PICKER_SIZE + 1}`)
  })

  it('lists ids one by one when the registry can’t group them', async () => {
    const client = {
      modelGroups: async () => undefined,
      registry: { allModelDetails: async () => [group('solo').details] },
    } as unknown as Client
    expect((await loadModels(client)).default?.members).toEqual(['solo'])
  })

  it('has no default when nothing is usable', async () => {
    const client = { modelGroups: async () => [] } as unknown as Client
    expect(await loadModels(client)).toEqual({ choices: [], default: null })
  })
})

describe('maxOutputFor', () => {
  const model = (o: Partial<AssistantModel>) => ({
    ...assistantModels([group('m')])[0],
    ...o,
  })

  it('allows a reasoning model more, for its thinking', () => {
    expect(maxOutputFor(model({}))).toBe(MAX_OUTPUT_TOKENS)
    expect(maxOutputFor(model({ reasoning: true }))).toBe(
      REASONING_MAX_OUTPUT_TOKENS,
    )
  })

  it('never asks more than the model’s own limit', () => {
    expect(
      maxOutputFor(model({ reasoning: true, maxOutputTokens: 4096 })),
    ).toBe(4096)
    expect(
      maxOutputFor(model({ maxOutputTokens: MAX_OUTPUT_TOKENS + 1 })),
    ).toBe(MAX_OUTPUT_TOKENS)
  })
})

describe('admitsNode', () => {
  const model = assistantModels([group('m', {}, ['m', 'vendor/m'])])[0]
  const capacity = (c: Partial<ModelCapacity>) =>
    ({
      inputUsdPer1m: 1,
      outputUsdPer1m: 2,
      toolUse: true,
      ...c,
    }) as ModelCapacity
  const node = (
    caps: Record<string, Partial<ModelCapacity>>,
    tools: string[] = [],
  ) => ({
    modelCapacities: Object.fromEntries(
      Object.entries(caps).map(([id, c]) => [id, capacity(c)]),
    ),
    builtinTools: tools.map((type) => ({ type })),
  })

  it('takes a paid node at the going rate', () => {
    expect(admitsNode(node({ m: {} }), model, false)).toBe(true)
  })

  it('refuses a node serving the model free, under any of its ids', () => {
    expect(
      admitsNode(
        node({ m: { inputUsdPer1m: 0, outputUsdPer1m: 0 } }),
        model,
        false,
      ),
    ).toBe(false)
    expect(
      admitsNode(
        node({ 'vendor/m': { inputUsdPer1m: 0, outputUsdPer1m: 0 } }),
        model,
        false,
      ),
    ).toBe(false)
    // Only output priced is still paid.
    expect(admitsNode(node({ m: { inputUsdPer1m: 0 } }), model, false)).toBe(
      true,
    )
  })

  it(`takes rates up to ${FAIR_PRICE_FACTOR}× the cheapest, and no more`, () => {
    const at = {
      inputUsdPer1m: 1 * FAIR_PRICE_FACTOR,
      outputUsdPer1m: 2 * FAIR_PRICE_FACTOR,
    }
    expect(admitsNode(node({ m: at }), model, false)).toBe(true)
    expect(
      admitsNode(
        node({ m: { ...at, inputUsdPer1m: at.inputUsdPer1m + 0.001 } }),
        model,
        false,
      ),
    ).toBe(false)
    expect(
      admitsNode(
        node({ m: { ...at, outputUsdPer1m: at.outputUsdPer1m + 0.001 } }),
        model,
        false,
      ),
    ).toBe(false)
  })

  it('refuses a node that says it can’t use tools, not one that says nothing', () => {
    expect(admitsNode(node({ m: { toolUse: false } }), model, false)).toBe(
      false,
    )
    expect(admitsNode(node({ m: { toolUse: undefined } }), model, false)).toBe(
      true,
    )
  })

  it('lets through a node that declares nothing for the model', () => {
    expect(admitsNode(node({}), model, false)).toBe(true)
  })

  it('needs web search, and nothing more, when the turn sends it', () => {
    expect(admitsNode(node({ m: {} }, ['zs_web_search']), model, true)).toBe(
      true,
    )
    expect(admitsNode(node({ m: {} }, ['zs_web_read']), model, true)).toBe(
      false,
    )
    expect(admitsNode(node({ m: {} }, []), model, true)).toBe(false)
    expect(admitsNode(node({ m: {} }, []), model, false)).toBe(true)
  })
})
