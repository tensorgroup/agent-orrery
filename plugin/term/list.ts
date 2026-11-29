// The exact numbers beside the picture: a header line and one line per agent.
// Pure: the pane turns each span into a Text element.
import type { AgentRow, Snapshot, Status } from '../contract/snapshot'
import { fmtAge, fmtTokens, modelLabel } from '../sim/format'
import { effortLevel, familyOf, type Family } from '../sim/model'

export type Span = { t: string; color?: string; dim?: boolean; bold?: boolean }
export type Line = Span[]

/** The family colors of the text list, as CSS hex. They match the picture. */
export const FAMILY_HEX: Record<Family, string> = {
  haiku: '#99d9ff',
  sonnet: '#5a9eff',
  opus: '#ffad52',
  fable: '#cc8cff',
  other: '#eb805c',
}
const SUN_HEX = '#ffd75e'

const STATUS: Record<Status, { word: string; color: string }> = {
  forming: { word: 'forming', color: '#9be7ff' },
  running: { word: 'running', color: '#7ee787' },
  waiting: { word: 'waiting', color: '#f2cc60' },
  'waiting-children': { word: 'children', color: '#a5b4fc' },
  idle: { word: 'idle', color: '#8b949e' },
  done: { word: 'done', color: '#d2a8ff' },
  failed: { word: 'failed', color: '#ff6b5e' },
  stopped: { word: 'stopped', color: '#8b949e' },
}

const ENDED: ReadonlySet<Status> = new Set(['done', 'failed', 'stopped'])

const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length))
const padLeft = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : ' '.repeat(n - s.length) + s)

/** A fill bar: green up to 60%, yellow up to 80%, then red. */
function fillBar(fill: number | null, width: number): Span[] {
  if (fill === null) return [{ t: '·'.repeat(width), dim: true }]
  const f = Math.max(0, Math.min(1, fill))
  const full = Math.round(f * width)
  const color = f >= 0.8 ? '#ff6b5e' : f >= 0.6 ? '#f2cc60' : '#7ee787'
  return [
    { t: '█'.repeat(full), color },
    { t: '░'.repeat(width - full), dim: true },
  ]
}

/** Effort ticks: one per level, low 1 to max 5. Unknown effort shows dots. */
function effortTicks(e: AgentRow['effort']): Span[] {
  const n = effortLevel(e)
  if (n === 0) return [{ t: '·····', dim: true }]
  return [
    { t: '▮'.repeat(n), color: n >= 4 ? '#ff9e64' : '#e3b341' },
    { t: '▯'.repeat(5 - n), dim: true },
  ]
}

/** The agents in tree order: each parent, then its children by start time. */
export function treeOrder(rows: readonly AgentRow[]): Array<{ row: AgentRow; depth: number; last: boolean[] }> {
  const kids = new Map<string | null, AgentRow[]>()
  const ids = new Set(rows.map((r) => r.id))
  for (const r of rows) {
    const parent = r.parentId !== null && ids.has(r.parentId) ? r.parentId : r.parentId === null ? null : '__orphan'
    const list = kids.get(parent) ?? []
    list.push(r)
    kids.set(parent, list)
  }
  for (const list of kids.values()) list.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
  const out: Array<{ row: AgentRow; depth: number; last: boolean[] }> = []
  // A bad parent chain (a cycle) must not loop: each row shows once.
  const seen = new Set<string>()
  const walk = (r: AgentRow, depth: number, last: boolean[]) => {
    if (seen.has(r.id)) return
    seen.add(r.id)
    out.push({ row: r, depth, last })
    const list = kids.get(r.id) ?? []
    list.forEach((c, i) => walk(c, depth + 1, [...last, i === list.length - 1]))
  }
  for (const r of kids.get(null) ?? []) walk(r, 0, [])
  const orphans = kids.get('__orphan') ?? []
  orphans.forEach((r, i) => walk(r, 1, [i === orphans.length - 1]))
  return out
}

/** The header line: mode, session time, cost, and how many agents work. */
export function headerLine(s: Snapshot, now: number, mode: 'live' | 'demo'): Line {
  const working = s.agents.filter((a) => a.parentId !== null && !ENDED.has(a.status)).length
  const total = s.agents.filter((a) => a.parentId !== null).length
  const line: Line = [
    { t: '☉ ', color: SUN_HEX, bold: true },
    { t: 'AGENT ORRERY', bold: true },
    { t: mode === 'demo' ? '  demo' : '  live', color: mode === 'demo' ? '#cc8cff' : '#7ee787' },
    { t: `  ${fmtAge(now - s.session.startedAt)}`, color: '#ffd75e' },
  ]
  if (s.session.costUsd !== null) line.push({ t: `  ≈$${s.session.costUsd.toFixed(2)}`, color: '#c8c9e8' })
  line.push({ t: `  ${working} working`, color: working > 0 ? '#7ee787' : undefined, dim: working === 0 })
  if (total > working) line.push({ t: ` · ${total - working} ended`, dim: true })
  return line
}

/** Which columns fit in a width. The name and the fill always show. */
function columnsFor(width: number) {
  return {
    model: width >= 46,
    status: width >= 36,
    age: width >= 56,
    tokens: width >= 64,
    effort: width >= 72,
  }
}

/** The width of the glyph and name part, before any tree branch. The fill bar and the percent always show. */
function nameWidth(width: number): number {
  const cols = columnsFor(width)
  const fixed = 2 + 9 + 5 + (cols.model ? 11 : 0) + (cols.effort ? 6 : 0) + (cols.tokens ? 7 : 0) + (cols.age ? 7 : 0) + (cols.status ? 9 : 0)
  return Math.max(4, Math.min(18, width - fixed))
}

/** The column names, aligned with the agent lines. */
export function columnHeaderLine(width: number): Line {
  const cols = columnsFor(width)
  let t = '  ' + pad('AGENT', nameWidth(width))
  if (cols.model) t += ' ' + pad('MODEL', 10)
  if (cols.effort) t += ' ' + pad('EFFRT', 5)
  t += ' ' + pad('CONTEXT', 13)
  if (cols.tokens) t += ' ' + padLeft('TOKENS', 6)
  if (cols.age) t += ' ' + padLeft('AGE', 6)
  if (cols.status) t += ' STATUS'
  return [{ t, dim: true, bold: true }]
}

/** One line per agent, in tree order, fitted to width. */
export function agentLines(s: Snapshot, now: number, width: number): Line[] {
  const cols = columnsFor(width)
  const baseNameW = nameWidth(width)
  const lines: Line[] = []
  for (const { row, depth, last } of treeOrder(s.agents)) {
    const fam = familyOf(row.model)
    const isSun = row.parentId === null
    const ended = ENDED.has(row.status)
    let branch = ''
    for (let i = 0; i < last.length; i++) {
      const isLast = last[i]!
      branch += i === last.length - 1 ? (isLast ? '└' : '├') : isLast ? ' ' : '│'
    }
    const glyph = isSun ? '☉' : depth === 1 ? '●' : '•'
    // The branch takes its cells from the name, so the columns stay aligned at each depth.
    const nameW = Math.max(1, baseNameW - branch.length)
    const line: Line = [
      { t: branch, dim: true },
      { t: glyph + ' ', color: isSun ? SUN_HEX : FAMILY_HEX[fam], dim: ended },
      { t: pad(row.name, nameW), bold: isSun, dim: ended },
    ]
    if (cols.model) line.push({ t: ' ' + pad(modelLabel(row.model), 10), color: isSun ? undefined : FAMILY_HEX[fam], dim: ended })
    if (cols.effort) line.push({ t: ' ' }, ...effortTicks(row.effort))
    const fill = row.tokens !== null && row.window ? row.tokens / row.window : null
    line.push({ t: ' ' }, ...fillBar(fill, 8))
    line.push({ t: ' ' + padLeft(fill === null ? '—' : `${Math.round(fill * 100)}%`, 4), dim: ended })
    if (cols.tokens) line.push({ t: ' ' + padLeft(fmtTokens(row.tokens), 6), dim: true })
    if (cols.age) line.push({ t: ' ' + padLeft(fmtAge((row.endedAt ?? now) - row.start), 6), dim: true })
    if (cols.status) {
      const st = STATUS[row.status]
      line.push({ t: ' ' + st.word, color: st.color })
    }
    lines.push(line)
  }
  return lines
}

/** The key: one glyph per model family, so the colors can be read without the list. */
export function keyLine(): Line {
  const fams: Array<[Family, string]> = [['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus'], ['fable', 'Fable'], ['other', 'other']]
  const line: Line = []
  for (const [f, label] of fams) line.push({ t: '● ', color: FAMILY_HEX[f] }, { t: label + ' ', dim: true })
  return line
}
