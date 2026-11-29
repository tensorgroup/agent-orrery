// Maps engine agent data to the Snapshot contract. Pure functions.
// No `$` and no run-time import from `claude-code` here.
import { SNAPSHOT_VERSION } from '../contract/snapshot'
import type { AgentRow, Snapshot, Status } from '../contract/snapshot'

export type EngineStatus = 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'

export type EngineAgent = {
  id: string
  parentId?: string
  name?: string
  description: string
  type: string
  label: string
  model?: string
  effort?: string | number
  tokenCount: number
  contextWindowSize?: number
  startTime: number
  status: EngineStatus
  lastRequest?: { model?: string; effort?: string | number }
}

export type MainInput = {
  model: string | null
  effort: string | number | null
  tokens: number | null
  window: number | null
  startedAt: number
  costUsd: number | null
}

export type Tracker = {
  /** The time of the first ended status, for each agent. */
  endedAt: Record<string, number>
  /** The last main tokens. */
  mainTokens: number | null
  /** Every id seen, with its parent. At most PARENT_CAP entries. */
  parentOf: Record<string, string | null>
  /** The last row of each ended agent. The plugin shows it after the engine drops the agent. */
  lastRows: Record<string, AgentRow>
}

const PARENT_CAP = 500
const KEEP_MS = 10_000
const NAME_MAX = 40
const LABEL_MAX = 80

export function emptyTracker(): Tracker {
  return { endedAt: {}, mainTokens: null, parentOf: {}, lastRows: {} }
}

const ENDED: ReadonlySet<EngineStatus> = new Set(['completed', 'failed', 'killed'])

const STATUS: Record<Exclude<EngineStatus, 'waiting'>, Status> = {
  pending: 'forming',
  running: 'running',
  idle: 'idle',
  completed: 'done',
  failed: 'failed',
  killed: 'stopped',
}

/**
 * Map one engine status. A waiting agent with any running descendant is waiting-children.
 * `parentOf` gives the parent each row is shown under. The default is the raw `parentId`.
 */
export function mapStatus(
  a: EngineAgent,
  all: EngineAgent[],
  parentOf: (c: EngineAgent) => string | null = c => c.parentId ?? null,
): Status {
  if (a.status !== 'waiting') return STATUS[a.status] ?? 'idle'
  const seen = new Set<string>([a.id])
  const queue = [a.id]
  while (queue.length > 0) {
    const id = queue.shift()
    for (const c of all) {
      if (parentOf(c) !== id || seen.has(c.id)) continue
      if (c.status === 'running') return 'waiting-children'
      seen.add(c.id)
      queue.push(c.id)
    }
  }
  return 'waiting'
}

/** Turn text into one line of at most `max` characters. A cut ends with an ellipsis. */
export function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}

function nameOf(a: EngineAgent): string {
  const pick = [a.name, a.description, a.type].map(s => (s ?? '').replace(/\s+/g, ' ').trim()).find(s => s !== '')
  return (pick ?? '').slice(0, NAME_MAX)
}

/** True when the snapshots are equal, except for `t`. */
export function sameContent(a: Snapshot | null, b: Snapshot): boolean {
  if (a === null) return false
  return JSON.stringify({ ...a, t: 0 }) === JSON.stringify({ ...b, t: 0 })
}

/** Build the snapshot. Return a new tracker. Do not change the input tracker. */
export function buildSnapshot(
  main: MainInput,
  agents: EngineAgent[],
  depthLimit: number | null,
  tracker: Tracker,
  now: number,
): { snapshot: Snapshot; tracker: Tracker } {
  // Parent history: update in place on a copy. A known id keeps its place in the order.
  const parentOf: Record<string, string | null> = { ...tracker.parentOf }
  for (const a of agents) parentOf[a.id] = a.parentId ?? null
  const excess = Object.keys(parentOf).length - PARENT_CAP
  if (excess > 0) for (const id of Object.keys(parentOf).slice(0, excess)) delete parentOf[id]

  // An ended agent stays for 10 s after endedAt, also when the engine still lists it.
  const endedAt: Record<string, number> = {}
  for (const a of agents) if (ENDED.has(a.status)) endedAt[a.id] = tracker.endedAt[a.id] ?? now
  const shown = agents.filter(a => !(a.id in endedAt && now - (endedAt[a.id] as number) >= KEEP_MS))

  // Ended agents that the engine dropped stay for 10 s after endedAt.
  const live = new Set(agents.map(a => a.id))
  const kept: AgentRow[] = []
  for (const [id, row] of Object.entries(tracker.lastRows)) {
    if (live.has(id) || row.endedAt === null || now - row.endedAt >= KEEP_MS) continue
    kept.push(row)
  }
  const listed = new Set<string>([...shown.map(a => a.id), ...kept.map(r => r.id)])

  // The nearest listed ancestor, else main.
  const parentFor = (id: string, start: string | null): string => {
    const seen = new Set<string>([id])
    let p = start
    while (p !== null && !seen.has(p)) {
      if (listed.has(p)) return p
      seen.add(p)
      p = parentOf[p] ?? null
    }
    return 'main'
  }

  // The status walk uses the parents the rows are shown under.
  const resolved = new Map(shown.map(a => [a.id, parentFor(a.id, a.parentId ?? null)]))
  const rows: AgentRow[] = shown.map(a => {
    const ended = ENDED.has(a.status)
    return {
      id: a.id,
      parentId: resolved.get(a.id) as string,
      name: nameOf(a),
      label: oneLine(a.label, LABEL_MAX),
      model: a.model || a.lastRequest?.model || null,
      effort: a.effort ?? a.lastRequest?.effort ?? null,
      tokens: a.tokenCount,
      window: a.contextWindowSize ?? null,
      start: a.startTime,
      endedAt: ended ? (endedAt[a.id] as number) : null,
      status: mapStatus(a, shown, c => resolved.get(c.id) ?? null),
    }
  })
  // A kept row re-attaches to its nearest listed ancestor, as the live rows do.
  const keptRows = kept.map(row => ({ ...row, parentId: parentFor(row.id, parentOf[row.id] ?? null) }))
  for (const row of keptRows) endedAt[row.id] = row.endedAt as number

  const mainTokens = main.tokens ?? tracker.mainTokens
  const mainRow: AgentRow = {
    id: 'main',
    parentId: null,
    name: 'main',
    label: '',
    model: main.model,
    effort: main.effort,
    tokens: mainTokens,
    window: main.window,
    start: main.startedAt || now,
    endedAt: null,
    status: 'running',
  }

  const lastRows: Record<string, AgentRow> = {}
  for (const row of [...rows, ...keptRows]) if (row.endedAt !== null) lastRows[row.id] = row

  return {
    snapshot: {
      v: SNAPSHOT_VERSION,
      t: now,
      session: { startedAt: main.startedAt || now, costUsd: main.costUsd, depthLimit },
      agents: [mainRow, ...rows, ...keptRows],
    },
    tracker: { endedAt, mainTokens, parentOf, lastRows },
  }
}
