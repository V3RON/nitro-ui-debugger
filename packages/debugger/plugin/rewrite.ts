/**
 * Edits the envelope of a message in its own text (§7.4, D-11). Everything that is not edited keeps its exact
 * bytes: payload numbers (64-bit integers, `1e400`, `1.0`, `-0`), key order and formatting. Parsing and
 * re-serializing would change all of those.
 */

/** The fields the hub may rewrite. A field set to `undefined` is removed; one left out is kept. */
export type EnvelopeChanges = {
  id?: number
  device?: string | undefined
  target?: string | undefined
  channels?: readonly string[]
}

/** A top-level member: everything between its delimiters, and where its value sits. */
type Member = { key: string; start: number; end: number; valueStart: number; valueEnd: number }

/** `text` must be a valid JSON object, as `parseMessage` guarantees. */
export function rewriteEnvelope(text: string, changes: EnvelopeChanges): string {
  const open = text.indexOf('{')
  const { members, close } = scan(text, open)
  // SPEC-GAP: §5.2 doesn't cover a repeated member. The hub routes on the last one (`JSON.parse`), but other
  // parsers read the first (yyjson does), so only the last one is forwarded.
  const last = new Map(members.map((member) => [member.key, member]))
  const pending = new Map<string, unknown>(Object.entries(changes))

  const parts: string[] = []
  for (const member of members) {
    if (last.get(member.key) !== member) continue
    if (!pending.has(member.key)) {
      parts.push(text.slice(member.start, member.end))
      continue
    }
    const value = pending.get(member.key)
    pending.delete(member.key)
    if (value === undefined) continue
    parts.push(text.slice(member.start, member.valueStart) + JSON.stringify(value) + text.slice(member.valueEnd, member.end))
  }
  for (const [key, value] of pending) {
    if (value !== undefined) parts.push(`${JSON.stringify(key)}:${JSON.stringify(value)}`)
  }
  return text.slice(0, open + 1) + parts.join(',') + text.slice(close)
}

function scan(text: string, open: number): { members: Member[]; close: number } {
  const members: Member[] = []
  let depth = 0
  let start = open + 1
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      i = stringEnd(text, i) - 1
    } else if (char === '{' || char === '[') {
      depth++
    } else if (depth > 0) {
      if (char === '}' || char === ']') depth--
    } else if (char === ',' || char === '}') {
      const member = readMember(text, start, i)
      if (member !== undefined) members.push(member)
      if (char === '}') return { members, close: i }
      start = i + 1
    }
  }
  throw new Error('not a JSON object')
}

function readMember(text: string, start: number, end: number): Member | undefined {
  const keyStart = skipSpace(text, start)
  if (keyStart >= end) return undefined
  const keyEnd = stringEnd(text, keyStart)
  // Decoded, so that a key written with escapes is still recognized.
  const key = JSON.parse(text.slice(keyStart, keyEnd)) as string
  const valueStart = skipSpace(text, text.indexOf(':', keyEnd) + 1)
  let valueEnd = end
  while (isSpace(text[valueEnd - 1])) valueEnd--
  return { key, start, end, valueStart, valueEnd }
}

/** The index just past the string that opens at `quote`. */
function stringEnd(text: string, quote: number): number {
  for (let end = text.indexOf('"', quote + 1); end >= 0; end = text.indexOf('"', end + 1)) {
    let escapes = 0
    while (text[end - 1 - escapes] === '\\') escapes++
    if (escapes % 2 === 0) return end + 1
  }
  throw new Error('unterminated string')
}

const isSpace = (char: string | undefined) => char === ' ' || char === '\n' || char === '\r' || char === '\t'

function skipSpace(text: string, from: number): number {
  let i = from
  while (isSpace(text[i])) i++
  return i
}
