// Fails if a snippet in the docs differs from its file, or a relative link goes nowhere.
//
//   bun docs/examples/check-docs.ts
//
// A code block names its file on the line above: `<!-- snippet: path/from/the/repository/root -->`.
// The block must be a run of whole lines of that file. Only `sh` and `text` blocks need no file.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

export const ROOT = resolve(import.meta.dir, '../..')
export const DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'docs/README.md',
  'docs/THIRD_PARTY.md',
  'docs/PROTOCOL.md',
  'docs/CLI.md',
  'packages/link/README.md',
  'packages/debugger/test/device/README.md',
]

const UNSOURCED = new Set(['sh', 'text'])

export type Block = { line: number; language: string; source: string | undefined; code: string }

export function codeBlocks(markdown: string): Block[] {
  const lines = markdown.split('\n')
  const blocks: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    const opening = /^( *)```(\w*)\s*$/.exec(lines[i]!)
    if (opening === null) continue
    const [, indent = '', language = ''] = opening
    const source = /^\s*<!-- snippet: (\S+) -->$/.exec(lines[i - 1] ?? '')?.[1]
    const body: string[] = []
    const start = i
    for (i++; i < lines.length && lines[i]!.trim() !== '```'; i++) body.push(lines[i]!.slice(indent.length))
    blocks.push({ line: start + 1, language, source, code: body.join('\n') })
  }
  return blocks
}

export function snippetProblems(markdown: string, read: (path: string) => string | undefined): string[] {
  return codeBlocks(markdown).flatMap(({ line, language, source, code }) => {
    if (source === undefined) {
      return UNSOURCED.has(language) ? [] : [`line ${line}: a \`${language}\` block names no file`]
    }
    const file = read(source)
    if (file === undefined) return [`line ${line}: ${source} does not exist`]
    if (!`\n${file}\n`.includes(`\n${code}\n`)) return [`line ${line}: the block differs from ${source}`]
    return []
  })
}

/** GitHub's anchor for a heading. */
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replaceAll(' ', '-')

const withoutCode = (markdown: string) => markdown.replace(/^ *```[\s\S]*?^ *```/gm, '')

export function links(markdown: string): string[] {
  const prose = withoutCode(markdown).replace(/`[^`\n]*`/g, 'code')
  // `[text](target)`, and the `[label]: target` lines of reference links.
  return [...prose.matchAll(/\]\(([^)\s]+)\)|^\[[^\]]+\]: +(\S+)/gm)].map((match) => (match[1] ?? match[2])!)
}

export function linkProblem(doc: string, link: string): string | undefined {
  if (/^[a-z]+:/i.test(link)) return undefined
  const [path = '', anchor] = link.split('#')
  const target = path === '' ? join(ROOT, doc) : resolve(ROOT, dirname(doc), path)
  if (relative(ROOT, target).startsWith('..')) return `${link} leaves the repository`
  if (!existsSync(target)) return `${link} does not exist`
  if (anchor === undefined) return undefined
  const headings = [...withoutCode(readFileSync(target, 'utf8')).matchAll(/^#{1,6} (.+)$/gm)]
  return headings.some((heading) => slug(heading[1]!) === anchor) ? undefined : `${link} names no heading`
}

export function readRepositoryFile(path: string): string | undefined {
  const file = join(ROOT, path)
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}

if (import.meta.main) {
  let failed = false
  for (const doc of DOCS) {
    const markdown = readFileSync(join(ROOT, doc), 'utf8')
    const sourced = codeBlocks(markdown).filter((block) => block.source !== undefined)
    const relativeLinks = links(markdown).filter((link) => !/^[a-z]+:/i.test(link))
    const problems = [
      ...snippetProblems(markdown, readRepositoryFile),
      ...relativeLinks.flatMap((link) => linkProblem(doc, link) ?? []),
    ]
    console.log(`${doc}: ${sourced.length} snippets, ${relativeLinks.length} relative links, ${problems.length} problems`)
    for (const problem of problems) console.log(`  ${problem}`)
    failed ||= problems.length > 0
  }
  process.exit(failed ? 1 : 0)
}
