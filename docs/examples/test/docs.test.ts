import { describe, expect, it } from 'bun:test'

import { DOCS, linkProblem, links, readRepositoryFile, snippetProblems } from '../check-docs'

describe('the docs', () => {
  for (const doc of DOCS) {
    it(`${doc}: every snippet matches its file`, () => {
      expect(snippetProblems(readRepositoryFile(doc)!, readRepositoryFile)).toEqual([])
    })
    it(`${doc}: every relative link resolves`, () => {
      expect(links(readRepositoryFile(doc)!).flatMap((link) => linkProblem(doc, link) ?? [])).toEqual([])
    })
  }
})

describe('the check itself', () => {
  const read = () => 'const port = 9230\nconst host = "localhost"\n'
  const block = (code: string, marker = '<!-- snippet: hub.ts -->') => `${marker}\n\`\`\`ts\n${code}\n\`\`\`\n`

  it('accepts a run of whole lines', () => {
    expect(snippetProblems(block('const host = "localhost"'), read)).toEqual([])
  })

  it('reports a changed line, part of a line, and a block without a file', () => {
    expect(snippetProblems(block('const port = 9231'), read)).toEqual(['line 2: the block differs from hub.ts'])
    expect(snippetProblems(block('port = 9230'), read)).toEqual(['line 2: the block differs from hub.ts'])
    expect(snippetProblems(block('const port = 9230', ''), read)).toEqual(['line 2: a `ts` block names no file'])
  })

  it('finds inline and reference links', () => {
    expect(links('[a](a.md) [![b][badge]][c]\n\n[c]: ./LICENSE\n')).toEqual(['a.md', './LICENSE'])
  })

  it('reports a missing file and a missing heading', () => {
    expect(linkProblem('docs/README.md', 'NOPE.md')).toBe('NOPE.md does not exist')
    expect(linkProblem('docs/README.md', '#nope')).toBe('#nope names no heading')
    expect(linkProblem('docs/README.md', '#known-limits')).toBeUndefined()
  })
})
