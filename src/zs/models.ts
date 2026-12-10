/**
 * Which models the assistant answers with, and which nodes may serve them.
 */
import type { Client, ModelCapacity, Operator } from '@txnlab/zerosignal'

type ModelGroup = NonNullable<Awaited<ReturnType<Client['modelGroups']>>>[0]

export interface AssistantModel {
  /** The id requests name. */
  id: string
  /**
   * Every id nodes serve this model under, `id` included. The SDK may route a
   * request to a node that spells the model another way.
   */
  members: string[]
  /** The lowest rate any node asks, USD per million tokens, before the protocol fee. */
  inputUsdPer1m: number
  outputUsdPer1m: number
  /** The smallest any node declares, so every node fits what fits this. */
  contextWindow: number
  /** The smallest output limit any node declares; 0 when none does. */
  maxOutputTokens: number
  /** It thinks before it answers, spending output tokens on it. */
  reasoning: boolean
}

/**
 * Models to offer first, best first, when the network has them. Names change
 * as nodes come and go, so these are hints: nothing depends on one existing.
 */
export const PREFERENCE: readonly string[] = ['glm-5.3-flashx', 'grok-4.7']

/**
 * The smallest context window offered: the instructions, the app's context
 * pack, the conversation and a few rounds of tool results must all fit, with
 * the answer.
 */
export const MIN_CONTEXT_WINDOW = 64_000

/** How many models the picker shows. */
export const PICKER_SIZE = 5

// Models tuned to drop their safety training, or for offensive security
// work: not what a reference app should default to because it is cheapest.
const UNSUITED_TAG = /uncensored|abliterated|crack|red-team|cyber/i

function assistantModel(group: ModelGroup): AssistantModel | null {
  const d = group.details
  if (!d) return null
  // A model that only draws pictures can't answer.
  if (d.output_modalities && !d.output_modalities.includes('text')) return null
  // The assistant works through function tools.
  if (d.tool_use !== true) return null
  if ((d.context_window ?? 0) < MIN_CONTEXT_WINDOW) return null
  if ((d.tags ?? []).some((t) => UNSUITED_TAG.test(t))) return null
  // The listed rate is the lowest non-zero one any node asks, so zero means
  // no node charges for it: there is no node `admitsNode` would take.
  if (!d.input_rate_usd_per_1m && !d.output_rate_usd_per_1m) return null
  return {
    id: group.id,
    members: group.members,
    inputUsdPer1m: d.input_rate_usd_per_1m,
    outputUsdPer1m: d.output_rate_usd_per_1m,
    contextWindow: d.context_window ?? 0,
    maxOutputTokens: d.max_output_tokens ?? 0,
    reasoning: d.reasoning?.supported === true,
  }
}

// What a typical turn costs at the lowest rates (8k tokens in, 800 out):
// only to order models, so it leaves out the fee, which is the same for all.
const typicalCost = (m: AssistantModel) =>
  8_000 * m.inputUsdPer1m + 800 * m.outputUsdPer1m

// By any of its ids: which spelling the catalog lists a model under depends
// on which nodes serve it.
function rank(m: AssistantModel): number {
  const i = PREFERENCE.findIndex((id) => m.members.includes(id))
  return i === -1 ? PREFERENCE.length : i
}

/** The models the assistant can use, best first: preferred, then cheapest. */
export function assistantModels(
  groups: readonly ModelGroup[],
): AssistantModel[] {
  return groups
    .map(assistantModel)
    .filter((m): m is AssistantModel => m !== null)
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        typicalCost(a) - typicalCost(b) ||
        a.id.localeCompare(b.id),
    )
}

/**
 * The models to offer, best first, at most PICKER_SIZE, and the default.
 * Empty while no node serving a usable model has been reached yet.
 */
export async function loadModels(
  client: Client,
  signal?: AbortSignal,
): Promise<{ choices: AssistantModel[]; default: AssistantModel | null }> {
  // Ungrouped only when the registry can't group: each id is then its own.
  const groups =
    (await client.modelGroups(signal)) ??
    (await client.registry.allModelDetails?.(signal))?.map((details) => ({
      id: details.id,
      members: [details.id],
      details,
    })) ??
    []
  const choices = assistantModels(groups).slice(0, PICKER_SIZE)
  return { choices, default: choices[0] ?? null }
}

/**
 * Output tokens to allow a model's answer. Every turn sets aside money for
 * the longest answer it could be, so this is what one turn reserves: kept
 * low for a plain model. A reasoning model spends output tokens thinking
 * before it writes a word, against the same limit, and at a low one it can
 * spend them all and answer nothing (still a paid turn), so it gets more.
 * Never above the model's own limit, which a node would refuse.
 */
export const MAX_OUTPUT_TOKENS = 2_000
export const REASONING_MAX_OUTPUT_TOKENS = 8_000

export function maxOutputFor(model: AssistantModel): number {
  const want = model.reasoning ? REASONING_MAX_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS
  return model.maxOutputTokens > 0
    ? Math.min(want, model.maxOutputTokens)
    : want
}

/**
 * How far above the model's cheapest seller a node's rates may be. The SDK
 * holds a ticket to its node's advertised rates, so this bounds what a turn
 * can cost by the going rate, while leaving room for ordinary spread
 * between nodes.
 */
export const FAIR_PRICE_FACTOR = 1.5

const WEB_TOOL_TYPES = ['zs_web_search', 'zs_web_read']

// A free node asks no token rate at all; the SPEC has a free model skip any
// minimum charge too, so its ticket is priced at 0.
const free = (c: ModelCapacity) => !c.inputUsdPer1m && !c.outputUsdPer1m

/**
 * Whether `op` may take this app's turn for `model` (`Request.admitNode`).
 * The SDK's routing does not check the request against these, and each
 * refusal here saves a reserve, or a paid turn, that would go wrong:
 *
 * - a node serving the model free. Free answers are rationed per account
 *   (20 a day, on chain), and once they are spent a free node's refusal
 *   stops the whole turn, as kind `funds`: "add money" to an account that has
 *   plenty. `ticketSpendGuard` refuses a free ticket too.
 * - a node pricing it far above the cheapest (FAIR_PRICE_FACTOR).
 * - a node that says it can't use tools, or lacks the web tools when the turn
 *   sends them.
 *
 * A node that declares nothing for the model is let through: its ticket's
 * price still meets `ticketSpendGuard`.
 */
export function admitsNode(
  op: Readonly<Pick<Operator, 'modelCapacities' | 'builtinTools'>>,
  model: AssistantModel,
  web: boolean,
): boolean {
  for (const id of model.members) {
    const c = op.modelCapacities[id]
    if (!c) continue
    if (free(c)) return false
    const fair = (rate: number, cheapest: number) =>
      // A hair over, so float rounding never refuses a node exactly at it.
      rate <= cheapest * FAIR_PRICE_FACTOR + 1e-9
    if (!fair(c.inputUsdPer1m, model.inputUsdPer1m)) return false
    if (!fair(c.outputUsdPer1m, model.outputUsdPer1m)) return false
    if (c.toolUse === false) return false
  }
  if (!web) return true
  const types = op.builtinTools.map((t) => t.type)
  return WEB_TOOL_TYPES.every((t) => types.includes(t))
}
