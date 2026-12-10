/**
 * Web citations in an answer.
 *
 * When the model searches the web (the node's `zs_web_search`), the node
 * numbers the turn's results from 1, across all its searches, and tells the
 * model to cite them as `[N]`. It sends each result as a `url_citation`
 * annotation, in that order, with no position in the text. So `[N]` means the
 * turn's Nth annotation.
 *
 * A turn's text is linked with its own annotations (`linkCitations`: `[3]`
 * becomes `[³](<url>)`). An answer that looked things up is several turns,
 * each numbering from 1, so the whole answer is numbered again by first
 * citation (`numberSources`) before it is shown: one source, one number.
 */

export interface Citation {
  url: string
  title: string
}

export interface Source extends Citation {
  /** Its number in the answer, in the order sources are first cited. */
  n: number
}

const SUPERSCRIPT = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹']
const superscript = (n: number) =>
  [...String(n)].map((d) => SUPERSCRIPT[Number(d)]).join('')

// A search result's title is a stranger's text: kept short, on one line.
const MAX_TITLE = 200

/** An http(s) URL, normalised, or null. `URL.toString` leaves no space, `<` or `>` in it. */
function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const u = new URL(value)
    return u.protocol === 'https:' || u.protocol === 'http:'
      ? u.toString()
      : null
  } catch {
    return null
  }
}

/**
 * A `url_citation` annotation as a citation, or null for any other kind, or
 * for a link that is not http(s): the chat renders it, so `javascript:` must
 * never get through.
 */
export function parseCitation(annotation: unknown): Citation | null {
  if (!annotation || typeof annotation !== 'object') return null
  const a = annotation as { type?: unknown; url?: unknown; title?: unknown }
  if (a.type !== undefined && a.type !== 'url_citation') return null
  const url = httpUrl(a.url)
  if (!url) return null
  const title =
    typeof a.title === 'string'
      ? a.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE)
      : ''
  return { url, title }
}

const marker = (n: number, url: string) => `[${superscript(n)}](<${url}>)`

// `[3]` and `[3, 4]`, but not a link's text `[3](…)` or a reference `[3]: …`.
const CITATION_RE = /\[(\d+(?:\s*,\s*\d+)*)\](?![(:])/g
// Code keeps its brackets (`arr[1]`): fenced blocks and inline spans.
const CODE_SPLIT_RE = /(```[\s\S]*?```|`[^`\n]*`)/g
// Some models wrap their citations in backticks: a span of citations alone.
const PURE_CITATION_RE = /^(?:\[\d+(?:\s*,\s*\d+)*\])+$/

function linkProse(text: string, numbered: readonly (Citation | null)[]) {
  return text.replace(CITATION_RE, (match, inner: string) => {
    let linked = false
    const out = inner.split(',').map((s) => {
      const n = parseInt(s.trim(), 10)
      const c = numbered[n - 1]
      if (!c) return `[${n}]`
      linked = true
      return marker(n, c.url)
    })
    return linked ? out.join('') : match
  })
}

/**
 * One turn's text with each `[N]` linked to the turn's Nth annotation
 * (`numbered`, in the order they came, null where one was not a usable
 * link). A number with no annotation stays as written, and so does code.
 */
export function linkCitations(
  text: string,
  numbered: readonly (Citation | null)[],
): string {
  if (!text || !numbered.length) return text
  return text
    .split(CODE_SPLIT_RE)
    .map((seg, i) => {
      if (i % 2 === 0) return linkProse(seg, numbered)
      if (seg.startsWith('```')) return seg
      const inner = seg.slice(1, -1)
      if (!PURE_CITATION_RE.test(inner)) return seg
      const all = (inner.match(/\d+/g) ?? []).every(
        (d) => numbered[parseInt(d, 10) - 1],
      )
      return all ? linkProse(inner, numbered) : seg
    })
    .join('')
}

/**
 * A citation link: ours (`[³](<url>)`), or one the model wrote itself with a
 * number for its text (`[3](url)`), which models do once earlier answers
 * showed them links.
 */
const LINK_RE = /\[([⁰¹²³⁴⁵⁶⁷⁸⁹]+|\d+)\]\((?:<([^<>\s]+)>|([^()<>\s]+))\)/g

/**
 * An answer's text with its citation links taken out, for the conversation a
 * later question sends. Each turn numbers its sources from 1, so an earlier
 * answer's numbers would point at other sources; and links in the history
 * teach the model to write links instead of `[N]`.
 */
export function withoutCitations(text: string): string {
  return text.replace(new RegExp(`[ \\t]*${LINK_RE.source}`, 'g'), '')
}

/**
 * The answer with its citation links renumbered by first citation, one number
 * per source, and the sources in that order. A source's title comes from
 * `citations`, else its site.
 */
export function numberSources(
  text: string,
  citations: readonly Citation[],
): { text: string; sources: Source[] } {
  const sources: Source[] = []
  const byUrl = new Map<string, Source>()
  const numbered = text.replace(
    LINK_RE,
    (match, _n: string, angled?: string, bare?: string) => {
      const url = httpUrl(angled ?? bare)
      if (!url) return match
      let s = byUrl.get(url)
      if (!s) {
        const title = citations.find((c) => c.url === url && c.title)?.title
        s = { n: sources.length + 1, url, title: title ?? siteOf(url) }
        byUrl.set(url, s)
        sources.push(s)
      }
      return marker(s.n, url)
    },
  )
  return { text: numbered, sources }
}

/** A source's site, for one with no title: "nytimes.com". */
export function siteOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}
