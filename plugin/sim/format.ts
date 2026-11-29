// Formatters for the page and the terminal pane. All of them return plain text.

const DASH = '—'

/** 45s, 12m, 2h05m. */
export function fmtAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h${String(m % 60).padStart(2, '0')}m`
}

function oneDecimal(n: number): string {
  return n.toFixed(1).replace(/\.0$/, '')
}

/** 999, 12.3k, 1.2M. */
export function fmtTokens(n: number | null): string {
  if (n === null) return DASH
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${oneDecimal(n / 1000)}k`
  return `${oneDecimal(n / 1_000_000)}M`
}

/** A whole percent. A dash when the window is not known. */
export function fmtPct(tokens: number | null, window: number | null): string {
  if (tokens === null || window === null || window <= 0) return DASH
  return `${Math.round((tokens / window) * 100)}%`
}

// The family and version anywhere in the id, so a prefix (us.anthropic.) or a suffix
// ([1m], -v1:0, a date) does not hide it. The minor version has 1 or 2 digits, so a date is not one.
const FAMILY = /claude-(opus|sonnet|haiku|fable)-(\d{1,2})(?:-(\d{1,2})(?!\d))?(?!\d)/

/** claude-sonnet-5-5 gives "Sonnet 5.5". Other ids stay as given, at most 16 characters. */
export function modelLabel(id: string | null): string {
  if (id === null) return '?'
  const m = FAMILY.exec(id)
  if (m) {
    const name = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1)
    return `${name} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
  }
  return id.slice(0, 16)
}

/** The tree text: the short name and the full id, or the full id when it has no known family. */
export function modelText(id: string | null): string {
  if (id === null) return '?'
  return FAMILY.test(id) ? `${modelLabel(id)} (${id})` : id
}

export function fmtEffort(e: string | number | null): string {
  return e === null ? DASH : String(e)
}
