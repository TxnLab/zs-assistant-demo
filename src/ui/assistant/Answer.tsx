import { memo } from 'react'
import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { siteOf } from '../../zs'
import type { Source } from '../../zs'

/**
 * `url` when it is an absolute http(s) URL, else null. Anything else that
 * reaches an `href` (`javascript:`, `data:`, a relative path, the empty
 * string react-markdown leaves for a URL it refused) is not made a link.
 */
export function httpUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

// `numberSources` writes each citation as a link whose text is the source's
// number in superscript digits: [³](<url>).
const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹'
const CITATION_TEXT = /^[⁰¹²³⁴⁵⁶⁷⁸⁹]+$/

function citationNumber(children: unknown): number | null {
  const text = Array.isArray(children) ? children.join('') : children
  if (typeof text !== 'string' || !CITATION_TEXT.test(text)) return null
  return Number([...text].map((c) => SUPERSCRIPT.indexOf(c)).join(''))
}

// Every link leaves the app in a new tab, and gives the page it opens no
// handle back on this one.
const OUT = { target: '_blank', rel: 'noopener noreferrer' } as const

function makeComponents(sources: readonly Source[]): Components {
  return {
    // Only `href`, `title` and `alt` are taken from the markdown:
    // react-markdown also passes its syntax node, which must not become an
    // attribute.
    a({ href, title, children }) {
      const n = citationNumber(children)
      const source = n === null ? undefined : sources.find((s) => s.n === n)
      if (n !== null && source) {
        // The label and title are the source's, so the link's address is the
        // source's too, not the one the model wrote here, which could send
        // "Netflix plans" anywhere. A source's own address may still be one
        // the model wrote (`numberSources`), so only http(s) is linked.
        const url = httpUrl(source.url)
        const label = `Source ${n}: ${source.title}`
        return (
          <sup className="cite">
            {url ? (
              <a href={url} {...OUT} aria-label={label} title={source.title}>
                {n}
              </a>
            ) : (
              <span aria-label={label}>{n}</span>
            )}
          </sup>
        )
      }
      const url = httpUrl(href)
      if (!url) return <>{children}</>
      return (
        <a href={url} {...OUT} title={title}>
          {children}
        </a>
      )
    },
    // An image loads the moment it renders, with no click. Its URL is the
    // model's, and an instruction planted in the data it read could have it
    // put the user's spending in that URL. Only the words are shown.
    img({ alt }) {
      return alt ? <>{alt}</> : null
    },
  }
}

/**
 * The model's answer as markdown. It is the model's text, and a model can be
 * talked into writing anything, so nothing in it may reach the network by
 * itself or run: raw HTML is dropped (`skipHtml`), images are shown as their
 * alt text, and only http(s) links are links, each opening in a new tab only
 * when the user clicks it.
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
        {sources.map((s) => {
          const url = httpUrl(s.url)
          const body = (
            <>
              <span className="source-title">{s.title}</span>
              <span className="source-site">{siteOf(s.url)}</span>
            </>
          )
          return (
            <li key={s.n} value={s.n}>
              <span className="source-n" aria-hidden="true">
                {s.n}
              </span>
              {url ? (
                <a href={url} {...OUT}>
                  {body}
                </a>
              ) : (
                <span>{body}</span>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
