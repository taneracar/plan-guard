/**
 * Splits a SQL file into statements. Semicolons inside quotes, dollar-quoted
 * bodies and comments do not end a statement. Comment-only pieces are dropped.
 */
export function splitStatements(source: string): string[] {
  const out: string[] = []
  let start = 0
  let hasCode = false
  let i = 0
  const flush = (end: number) => {
    const text = source.slice(start, end).trim()
    if (hasCode && text) out.push(text)
    hasCode = false
  }
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === '-' && next === '-') {
      const eol = source.indexOf('\n', i)
      i = eol === -1 ? source.length : eol + 1
    } else if (ch === '/' && next === '*') {
      i = endOfBlockComment(source, i)
    } else if (ch === "'") {
      hasCode = true
      const escapes = /(^|[^A-Za-z0-9_$])[eE]$/.test(source.slice(Math.max(0, i - 2), i))
      i = endOfQuoted(source, i, "'", escapes)
    } else if (ch === '"') {
      hasCode = true
      i = endOfQuoted(source, i, '"', false)
    } else if (ch === '$' && !/[A-Za-z0-9_$]/.test(source[i - 1] ?? ' ')) {
      hasCode = true
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(source.slice(i, i + 70))?.[0]
      if (!tag) i++
      else {
        const close = source.indexOf(tag, i + tag.length)
        if (close === -1) throw new Error(`Unterminated ${tag} string`)
        i = close + tag.length
      }
    } else if (ch === ';') {
      flush(i)
      start = ++i
    } else {
      if (!/\s/.test(ch)) hasCode = true
      i++
    }
  }
  flush(source.length)
  return out
}

function endOfQuoted(source: string, open: number, quote: string, backslashEscapes: boolean): number {
  for (let i = open + 1; i < source.length; i++) {
    if (backslashEscapes && source[i] === '\\') i++
    else if (source[i] === quote) {
      if (source[i + 1] === quote) i++
      else return i + 1
    }
  }
  throw new Error(`Unterminated ${quote} string`)
}

/** Postgres block comments nest. */
function endOfBlockComment(source: string, open: number): number {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '/' && source[i + 1] === '*') {
      depth++
      i++
    } else if (source[i] === '*' && source[i + 1] === '/') {
      depth--
      i++
      if (depth === 0) return i + 1
    }
  }
  throw new Error('Unterminated block comment')
}

/** A statement without its leading comments, for matching the first keyword and for display. */
export function stripLeadingComments(sql: string): string {
  let text = sql.trimStart()
  for (;;) {
    if (text.startsWith('--')) {
      const eol = text.indexOf('\n')
      text = eol === -1 ? '' : text.slice(eol + 1).trimStart()
    } else if (text.startsWith('/*')) {
      text = text.slice(endOfBlockComment(text, 0)).trimStart()
    } else return text
  }
}

/** Reads `-- key: value` lines from the top of a file, stopping at the first line of SQL. */
export function readHeader(source: string): Map<string, string> {
  const header = new Map<string, string>()
  for (const line of source.split('\n')) {
    if (line.trim() === '') continue
    if (!line.startsWith('--')) break
    const match = /^--\s*([a-z-]+):\s*(.+?)\s*$/.exec(line)
    if (match) header.set(match[1]!, match[2]!)
  }
  return header
}
