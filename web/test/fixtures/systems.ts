// Snapshot fixtures for the simulation tests.
import { SNAPSHOT_VERSION, type AgentRow, type Snapshot, type Status } from '../../../plugin/contract/snapshot'
import { C } from '../../../plugin/sim/constants'
import { orbitElements } from '../../../plugin/sim/hash'
import { meanMotion, systemFloorFactor } from '../../../plugin/sim/kepler'
import type { LayoutNode } from '../../../plugin/sim/layout'
import { placeChildren } from '../../../plugin/sim/layout'
import { displayRadius, massRatio } from '../../../plugin/sim/mass'

export function row(
  id: string,
  parentId: string | null,
  tokens: number | null,
  opts: { start?: number; status?: Status } = {},
): AgentRow {
  return {
    id,
    parentId,
    name: id,
    label: '',
    model: null,
    effort: null,
    tokens,
    window: null,
    start: opts.start ?? 0,
    endedAt: null,
    status: opts.status ?? 'running',
  }
}

export function snapshot(agents: AgentRow[], t = 0): Snapshot {
  return { v: SNAPSHOT_VERSION, t, session: { startedAt: 0, costUsd: null, depthLimit: 3 }, agents }
}

export const SIX_MIX_PLANETS = [4_000, 20_000, 50_000, 100_000, 150_000, 180_000]

/** Sun 120k, six planets 4k to 180k, no moons. */
export function sixMix(): Snapshot {
  return snapshot([
    row('main', null, 120_000),
    ...SIX_MIX_PLANETS.map((t, i) => row(`p${i + 1}`, 'main', t, { start: 1000 * (i + 1) })),
  ])
}

/** Sun 120k, twenty planets at 400k. */
export function twentyHeavy(): Snapshot {
  return snapshot([
    row('main', null, 120_000),
    ...Array.from({ length: 20 }, (_, i) => row(`h${i + 1}`, 'main', 400_000, { start: 1000 * (i + 1) })),
  ])
}

/** Moons of example-6p8m: [planet index, tokens]. 3 moons on p3, 3 on p5, 2 on p6. */
export const EXAMPLE_MOONS: [number, number][] = [
  [3, 10_000],
  [3, 30_000],
  [3, 60_000],
  [5, 20_000],
  [5, 40_000],
  [5, 15_000],
  [6, 50_000],
  [6, 25_000],
]

/** The worked example: sun 120k, six planets 4k to 180k, eight moons over three planets. */
export function example6p8m(): Snapshot {
  const s = sixMix()
  EXAMPLE_MOONS.forEach(([p, t], i) =>
    s.agents.push(row(`m${i + 1}`, `p${p}`, t, { start: 10_000 + 1000 * (i + 1) })),
  )
  return s
}

/** The settled layout tree (spring targets) for a snapshot. The root is the 'main' row. */
export function settledTree(s: Snapshot): LayoutNode {
  const build = (r: AgentRow, level: number, mu: number): LayoutNode => ({
    id: r.id,
    level,
    radius: displayRadius(r.tokens, level),
    mu,
    e: orbitElements(r.id).e,
    start: r.start,
    children: s.agents
      .filter((c) => c.parentId === r.id)
      .map((c) => build(c, level + 1, mu * massRatio(c.tokens))),
  })
  const sun = s.agents.find((r) => r.parentId === null)
  if (!sun) throw new Error('fixture has no sun')
  return build(sun, 0, C.P_SUN)
}

/** Periods in seconds of the children of n, in slot order, after the period floor. */
export function childPeriods(n: LayoutNode): number[] {
  const placed = placeChildren(n, n.mu)
  const byId = new Map(n.children.map((c) => [c.id, c]))
  const nus = placed.map((p) => meanMotion(byId.get(p.id)!.level, n.mu, byId.get(p.id)!.mu, p.a))
  const level = n.level + 1
  const f = nus.length ? systemFloorFactor(level, nus[0]!) : 1
  return nus.map((nu) => (2 * Math.PI) / (nu * f))
}
