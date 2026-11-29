// The demo source. It makes up seeded, repeatable snapshots.
// It uses the same Source interface as the live bridge.
import { SNAPSHOT_VERSION, type AgentRow, type Snapshot, type Status } from '../../../plugin/contract/snapshot'
import type { Source } from './live'
import { mulberry32 } from '../sim/hash'

/** The demo loops after 5 minutes. */
export const DEMO_LOOP_MS = 300_000
const FORM_S = 2
export const RESUME_GAP_S = 8
/** The live plugin drops an ended agent this long after its end. */
const DROP_AFTER_S = 10
const SUN_FALL_FROM = 285

type Spec = {
  id: string
  parentId: string | null
  name: string
  label: string
  model: string
  effort: string
  /** Second of the loop when the agent starts. */
  start: number
  /** Tokens added each second. */
  rate: number
  window: number
  /** The agent ends at this second with this status. */
  end?: { at: number; status: Status }
  /** The agent resumes RESUME_GAP_S seconds after it ended. */
  resumes?: boolean
  /** From this second, the agent waits for its children. */
  waitFrom?: number
  /** The agent is waiting or idle between these seconds. It has no running children then. */
  pause?: { from: number; to: number; status: 'waiting' | 'idle' }
  /** The agent ends as done at this second, near the loop end. Children end before parents. */
  finalAt?: number
}

const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-5'
const OPUS = 'claude-opus-5-5'
const FABLE = 'claude-fable-5-2'
const OTHER = 'gpt-6'

const SPECS: Spec[] = [
  { id: 'main', parentId: null, name: 'main', label: 'Plan the release', model: OPUS, effort: 'high', start: 0, rate: 900, window: 1_000_000 },
  { id: 'p1', parentId: 'main', name: 'scout', label: 'Read the repository', model: HAIKU, effort: 'low', start: 5, rate: 500, window: 200_000, end: { at: 150, status: 'done' } },
  { id: 'p2', parentId: 'main', name: 'builder', label: 'Write the parser', model: SONNET, effort: 'medium', start: 15, rate: 1100, window: 200_000, finalAt: 261 },
  { id: 'p3', parentId: 'main', name: 'architect', label: 'Design the module split', model: OPUS, effort: 'high', start: 30, rate: 1500, window: 400_000, waitFrom: 55, finalAt: 267 },
  { id: 'p4', parentId: 'main', name: 'reviewer', label: 'Review the diff', model: FABLE, effort: 'xhigh', start: 50, rate: 1200, window: 400_000, end: { at: 80, status: 'done' }, resumes: true, finalAt: 270 },
  { id: 'p5', parentId: 'main', name: 'researcher', label: 'Compare other tools', model: OTHER, effort: 'max', start: 75, rate: 1000, window: 200_000, finalAt: 264 },
  { id: 'p6', parentId: 'main', name: 'tester', label: 'Run the test suite', model: SONNET, effort: 'medium', start: 100, rate: 700, window: 200_000, finalAt: 258, pause: { from: 150, to: 200, status: 'waiting' } },
  { id: 'm1', parentId: 'p2', name: 'lexer', label: 'Write the lexer', model: HAIKU, effort: 'low', start: 40, rate: 600, window: 200_000, finalAt: 252 },
  { id: 'm2', parentId: 'p2', name: 'grammar', label: 'Check the grammar', model: SONNET, effort: 'medium', start: 60, rate: 700, window: 200_000, end: { at: 90, status: 'failed' } },
  { id: 'm3', parentId: 'p3', name: 'api', label: 'Sketch the API', model: SONNET, effort: 'high', start: 55, rate: 800, window: 200_000, finalAt: 249 },
  { id: 'm4', parentId: 'p3', name: 'storage', label: 'Plan the storage', model: OPUS, effort: 'xhigh', start: 70, rate: 900, window: 200_000, waitFrom: 85, finalAt: 255 },
  { id: 'mm1', parentId: 'm4', name: 'schema', label: 'Draft the schema', model: HAIKU, effort: 'low', start: 85, rate: 450, window: 200_000, finalAt: 240 },
  { id: 'm5', parentId: 'p5', name: 'bench', label: 'Run the benchmarks', model: OTHER, effort: 'high', start: 90, rate: 650, window: 200_000, finalAt: 246 },
  { id: 'm6', parentId: 'p5', name: 'survey', label: 'Read the papers', model: FABLE, effort: 'max', start: 105, rate: 750, window: 200_000, end: { at: 130, status: 'stopped' } },
  { id: 'm7', parentId: 'p5', name: 'notes', label: 'Write the notes', model: SONNET, effort: 'low', start: 110, rate: 500, window: 200_000, finalAt: 243, pause: { from: 170, to: 210, status: 'idle' } },
]

/** Each loop uses fresh ids, so the page sees clean ends and new bodies. */
const tag = (id: string, loop: number): string => (id === 'main' ? id : `${id}~${loop}`)

/** The demo snapshot for a seed and an elapsed time. It is a pure function. */
export function demoSnapshot(seed: number, elapsedMs: number, t0: number): Snapshot {
  const loop = Math.floor(elapsedMs / DEMO_LOOP_MS)
  const lt = (elapsedMs - loop * DEMO_LOOP_MS) / 1000
  const loopStart = t0 + loop * DEMO_LOOP_MS
  const agents: AgentRow[] = []
  let total = 0
  SPECS.forEach((sp, i) => {
    if (lt < sp.start) return
    const rate = sp.rate * (0.8 + 0.4 * mulberry32(seed * 7919 + i * 104729 + 13)())
    const resumeAt = sp.end && sp.resumes ? sp.end.at + RESUME_GAP_S : null
    const ended = sp.end !== undefined && lt >= sp.end.at && (resumeAt === null || lt < resumeAt)
    const finished = sp.finalAt !== undefined && lt >= sp.finalAt
    // The agent does not grow while it is ended.
    let active = Math.min(lt, sp.finalAt ?? Infinity) - sp.start
    if (sp.end && lt >= sp.end.at) {
      active = Math.min(lt, sp.finalAt ?? Infinity) - sp.start
      if (resumeAt === null) active = Math.min(active, sp.end.at - sp.start)
      else if (lt < resumeAt) active = sp.end.at - sp.start
      else active -= RESUME_GAP_S
    }
    let tokens = Math.min(Math.round(2000 + rate * active), Math.floor(sp.window * 0.95))
    // The sun shrinks at the loop end. It falls smoothly to its start value.
    if (sp.id === 'main' && lt > SUN_FALL_FROM) {
      const f = (lt - SUN_FALL_FROM) / (DEMO_LOOP_MS / 1000 - SUN_FALL_FROM)
      tokens = Math.round(tokens + (2000 - tokens) * f)
    }
    let status: Status
    if (ended) status = sp.end!.status
    else if (finished) status = 'done'
    else if (sp.pause && lt >= sp.pause.from && lt < sp.pause.to) status = sp.pause.status
    else if (lt < sp.start + FORM_S) status = 'forming'
    else if (sp.waitFrom !== undefined && lt >= sp.waitFrom) status = 'waiting-children'
    else status = 'running'
    total += tokens
    // The live plugin drops an ended row after 10 s. The cost keeps its tokens.
    const endAt = ended ? sp.end!.at : finished ? sp.finalAt! : null
    if (endAt !== null && lt >= endAt + DROP_AFTER_S) return
    agents.push({
      id: tag(sp.id, loop),
      parentId: sp.parentId === null ? null : tag(sp.parentId, loop),
      name: sp.name,
      label: sp.label,
      model: sp.model,
      effort: sp.effort,
      tokens,
      window: sp.window,
      start: sp.id === 'main' ? t0 : loopStart + sp.start * 1000,
      endedAt: ended ? loopStart + sp.end!.at * 1000 : finished ? loopStart + sp.finalAt! * 1000 : null,
      status,
    })
  })
  return {
    v: SNAPSHOT_VERSION,
    t: t0 + elapsedMs,
    session: { startedAt: t0, costUsd: Math.round(total * 0.00002 * 100) / 100, depthLimit: 3 },
    agents,
  }
}

type DemoOpts = { seed: number; now: () => number }

/**
 * The demo source. It reads time from opts.now, not from the wall clock.
 * It emits one snapshot for each whole demo second.
 */
export function createDemo(opts: DemoOpts): Source {
  const t0 = opts.now()
  return {
    subscribe(onSnapshot, onState) {
      onState('live')
      let last = -1
      const emit = () => {
        const sec = Math.max(0, Math.floor((opts.now() - t0) / 1000))
        if (sec === last) return
        last = sec
        onSnapshot(demoSnapshot(opts.seed, sec * 1000, t0))
      }
      emit()
      const timer = setInterval(emit, 100)
      return () => clearInterval(timer)
    },
  }
}

const FIXTURE_MODELS = [HAIKU, SONNET, OPUS, FABLE, OTHER]
const FIXTURE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

/** A fixed snapshot with n active bodies (planets and moons) for the frame-time check. */
export function createLoadFixture(n: number, t = 1_800_000_000_000): Snapshot {
  const count = Math.max(0, Math.floor(n))
  const planets = Math.min(count, Math.max(1, Math.ceil(count / 4)))
  const agents: AgentRow[] = [
    { id: 'main', parentId: null, name: 'main', label: 'Load fixture', model: OPUS, effort: 'high', tokens: 120_000, window: 1_000_000, start: t, endedAt: null, status: 'running' },
  ]
  for (let i = 0; i < count; i++) {
    const isPlanet = i < planets
    // Moons go round-robin on the planets. Some moons sit on a moon, never deeper.
    const j = i - planets
    const parentId = isPlanet ? 'main' : i % 5 === 0 && j >= planets && j < 2 * planets ? `b${j}` : `b${j % planets}`
    agents.push({
      id: `b${i}`,
      parentId,
      name: `${isPlanet ? 'planet' : 'moon'} ${i}`,
      label: 'Load fixture body',
      model: FIXTURE_MODELS[i % FIXTURE_MODELS.length]!,
      effort: FIXTURE_EFFORTS[(i * 3) % FIXTURE_EFFORTS.length]!,
      tokens: 8000 + ((i * 7919) % 120) * 1000,
      window: 200_000,
      start: t + i * 1000,
      endedAt: null,
      status: 'running',
    })
  }
  return { v: SNAPSHOT_VERSION, t, session: { startedAt: t, costUsd: null, depthLimit: 3 }, agents }
}
