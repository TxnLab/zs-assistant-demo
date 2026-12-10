import {
  linkCitations,
  numberSources,
  parseCitation,
  siteOf,
  withoutCitations,
} from './citations'

const a = { url: 'https://a.example/', title: 'A' }
const b = { url: 'https://b.example/x', title: 'B' }

describe('parseCitation', () => {
  it('takes a url_citation, and trims its title to one line', () => {
    expect(
      parseCitation({
        type: 'url_citation',
        url: 'https://a.example',
        title: ' A\n  page ',
      }),
    ).toEqual({ url: 'https://a.example/', title: 'A page' })
  })

  it('refuses another kind, and a link that is not http(s)', () => {
    expect(
      parseCitation({ type: 'file_citation', url: 'https://a.example' }),
    ).toBeNull()
    expect(parseCitation({ url: 'javascript:alert(1)' })).toBeNull()
    expect(parseCitation(null)).toBeNull()
  })
})

describe('linkCitations', () => {
  it('links [N] to the Nth annotation', () => {
    expect(linkCitations('Yes [1], and [2].', [a, b])).toBe(
      'Yes [¹](<https://a.example/>), and [²](<https://b.example/x>).',
    )
  })

  it('links a list, and leaves a number with no annotation as written', () => {
    expect(linkCitations('See [1, 3].', [a])).toBe(
      'See [¹](<https://a.example/>)[3].',
    )
    expect(linkCitations('See [2].', [a, null])).toBe('See [2].')
  })

  it('leaves code alone, except a span of citations alone', () => {
    expect(linkCitations('`arr[1]` and `[1]`', [a])).toBe(
      '`arr[1]` and [¹](<https://a.example/>)',
    )
    expect(linkCitations('```\nx[1]\n```', [a])).toBe('```\nx[1]\n```')
  })
})

describe('withoutCitations', () => {
  it('takes out our links and the model’s own numbered ones', () => {
    expect(
      withoutCitations(
        'Yes [¹](<https://a.example/>) and [2](https://b.example/x).',
      ),
    ).toBe('Yes and.')
  })
})

describe('numberSources', () => {
  it('numbers sources by first citation across rounds, one number each', () => {
    // Two rounds, each numbering from 1.
    const text =
      'One [¹](<https://b.example/x>). Two [¹](<https://a.example/>) [²](<https://b.example/x>).'
    const out = numberSources(text, [a, b])
    expect(out.text).toBe(
      'One [¹](<https://b.example/x>). Two [²](<https://a.example/>) [¹](<https://b.example/x>).',
    )
    expect(out.sources).toEqual([
      { n: 1, ...b },
      { n: 2, ...a },
    ])
  })

  it('titles a source with no citation by its site', () => {
    const out = numberSources('[¹](<https://www.c.example/p>)', [])
    expect(out.sources[0].title).toBe('c.example')
  })
})

it('siteOf drops www, and returns a non-URL as is', () => {
  expect(siteOf('https://www.nytimes.com/x')).toBe('nytimes.com')
  expect(siteOf('nope')).toBe('nope')
})
