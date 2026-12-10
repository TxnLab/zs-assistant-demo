import { memo } from 'react'
import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { siteOf } from '../../zs'
import type { Source } from '../../zs'

// `numberSources` writes each citation as a link whose text is the source's
// number in superscript digits: [³](<url>).
const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹'
const CITATION_TEXT = /^[⁰¹²³⁴⁵⁶⁷⁸⁹]+$/

function citationNumber(children: unknown): number | null {
  const text = Array.isArray(children) ? children.join('') : children
  if (typeof text !== 'string' || !CITATION_TEXT.test(text)) return null
  return Number([...text].map((c) => SUPERSCRIPT.indexOf(c)).join(''))
}

function makeComponents(sources: readonly Source[]): Components {
  return {
    // Only `href` and `title` are taken from the markdown: react-markdown
    // also passes its syntax node, which must not become an attribute.
    a({ href, title, children }) {
      const n = citationNumber(children)
      // Every link leaves the app in a new tab, and gives the page it opens
      // no handle back on this one.
      const common = { href, target: '_blank', rel: 'noopener noreferrer' }
      if (n === null) {
        return (
          <a {...common} title={title}>
            {children}
          </a>
        )
      }
      const source = sources.find((s) => s.n === n)
      return (
        <sup className="cite">
          <a
            {...common}
            aria-label={`Source ${n}${source ? `: ${source.title}` : ''}`}
            title={source?.title}
          >
            {n}
          </a>
        </sup>
      )
    },
  }
}

/**
 * The model's answer as markdown. It is the model's text, and a model can be
 * talked into writing anything: raw HTML is dropped (`skipHtml`), and
 * react-markdown's default URL filter refuses `javascript:` and the like.
 */
export const AnswerText = memo(function AnswerText({
  text,
  sources = [],
}: {
  text: string
  sources?: readonly Source[]
}) {
  return (
    <div className="answer-text">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={makeComponents(sources)}
      >
        {text}
      </Markdown>
    </div>
  )
})

export function SourceList({ sources }: { sources: readonly Source[] }) {
  if (sources.length === 0) return null
  return (
    <div className="sources">
      <p className="sources-title">Sources</p>
      <ol className="sources-list">
        {sources.map((s) => (
          <li key={s.n} value={s.n}>
            <span className="source-n" aria-hidden="true">
              {s.n}
            </span>
            <a href={s.url} target="_blank" rel="noopener noreferrer">
              <span className="source-title">{s.title}</span>
              <span className="source-site">{siteOf(s.url)}</span>
            </a>
          </li>
        ))}
      </ol>
    </div>
  )
}
