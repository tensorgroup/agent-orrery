import { describe, expect, it } from 'vitest'
import { C } from '../../../plugin/sim/constants'
import { placeChildren, systemExtent, type LayoutNode } from '../../../plugin/sim/layout'
import { displayRadius, massRatio } from '../../../plugin/sim/mass'
import { childPeriods, example6p8m, settledTree, sixMix, twentyHeavy } from '../fixtures/systems'

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function node(
  id: string,
  level: number,
  tokens: number,
  P: number,
  e: number,
  start: number,
  children: LayoutNode[] = [],
): LayoutNode {
  return { id, level, radius: displayRadius(tokens, level), mu: P * massRatio(tokens), e, start, children }
}

/** Check every system in the tree. Return the number of systems checked. */
function expectNoOverlap(n: LayoutNode): number {
  if (n.children.length === 0) return 0
  const placed = placeChildren(n, n.mu)
  expect(placed).toHaveLength(n.children.length)
  const byId = new Map(n.children.map((c) => [c.id, c]))
  let inner = n.radius
  for (const p of placed) {
    const c = byId.get(p.id)!
    expect(p.extent).toBeCloseTo(systemExtent(c, c.mu), 12)
    const peri = p.a * (1 - c.e) - p.extent
    expect(peri).toBeGreaterThan(inner)
    inner = p.a * (1 + c.e) + p.extent
  }
  expect(systemExtent(n, n.mu)).toBeGreaterThanOrEqual(inner - 1e-12)
  let count = 1
  for (const c of n.children) count += expectNoOverlap(c)
  return count
}

function outerA(n: LayoutNode): number {
  return Math.max(...placeChildren(n, n.mu).map((p) => p.a))
}

describe('layout', () => {
  it('orbits never overlap', () => {
    const rnd = mulberry32(12345)
    let systems = 0
    for (let k = 0; k < 200; k++) {
      const nPlanets = 1 + Math.floor(rnd() * 20)
      // Every tenth system uses the largest e for all bodies.
      const eOf = () => (k % 10 === 0 ? C.E_MAX : rnd() * C.E_MAX)
      const planets: LayoutNode[] = []
      for (let i = 0; i < nPlanets; i++) {
        const pt = Math.floor(rnd() * 1_000_001)
        const pmu = C.P_SUN * massRatio(pt)
        const moons: LayoutNode[] = []
        const nMoons = rnd() < 0.4 ? Math.floor(rnd() * 5) : 0
        for (let j = 0; j < nMoons; j++) {
          const mt = Math.floor(rnd() * 1_000_001)
          const mmu = pmu * massRatio(mt)
          const deep = rnd() < 0.2 ? [node(`d${k}-${i}-${j}`, 3, rnd() * 1e6, mmu, eOf(), 0)] : []
          moons.push(node(`m${k}-${i}-${j}`, 2, mt, pmu, eOf(), Math.floor(rnd() * 100), deep))
        }
        planets.push(node(`p${k}-${i}`, 1, pt, C.P_SUN, eOf(), Math.floor(rnd() * 100), moons))
      }
      const sun: LayoutNode = {
        id: 'main',
        level: 0,
        radius: displayRadius(rnd() * 1e6, 0),
        mu: C.P_SUN,
        e: 0,
        start: 0,
        children: planets,
      }
      systems += expectNoOverlap(sun)
    }
    expect(systems).toBeGreaterThan(200)
  })

  it('slots follow start order, with id as the tie-break', () => {
    const sun = node('main', 0, 100_000, C.P_SUN, 0, 0, [
      node('b', 1, 1000, C.P_SUN, 0, 5),
      node('c', 1, 1000, C.P_SUN, 0, 1),
      node('a', 1, 1000, C.P_SUN, 0, 5),
    ])
    sun.mu = C.P_SUN
    expect(placeChildren(sun, sun.mu).map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })

  it('moon heavier in tokens than its planet still fits', () => {
    const pmu = massRatio(4_000)
    const planet = node('p', 1, 4_000, C.P_SUN, C.E_MAX, 1, [node('m', 2, 900_000, pmu, C.E_MAX, 2)])
    expect(planet.children[0]!.radius).toBeGreaterThan(planet.radius)
    const sun: LayoutNode = {
      id: 'main',
      level: 0,
      radius: 3,
      mu: C.P_SUN,
      e: 0,
      start: 0,
      children: [planet, node('q', 1, 4_000, C.P_SUN, C.E_MAX, 3)],
    }
    expectNoOverlap(sun)
    const m = placeChildren(planet, planet.mu)[0]!
    expect(systemExtent(planet, planet.mu)).toBeCloseTo(m.a * (1 + C.E_MAX) + m.extent, 12)
  })

  it('a growing body pushes the outer bodies out and leaves the inner ones', () => {
    const make = (t3: number): LayoutNode => ({
      id: 'main',
      level: 0,
      radius: 3,
      mu: C.P_SUN,
      e: 0,
      start: 0,
      children: [10_000, 50_000, t3, 80_000, 20_000].map((t, i) =>
        node(`p${i}`, 1, t, C.P_SUN, 0.01, i),
      ),
    })
    const before = placeChildren(make(20_000), C.P_SUN)
    const after = placeChildren(make(800_000), C.P_SUN)
    expect(after[0]!.a).toBe(before[0]!.a)
    expect(after[1]!.a).toBe(before[1]!.a)
    expect(after[2]!.a).toBeGreaterThan(before[2]!.a)
    expect(after[3]!.a).toBeGreaterThan(before[3]!.a)
    expect(after[4]!.a).toBeGreaterThan(before[4]!.a)
  })

  it('a new body with 0 tokens has a valid slot', () => {
    const sun: LayoutNode = {
      id: 'main',
      level: 0,
      radius: 3,
      mu: C.P_SUN,
      e: 0,
      start: 0,
      children: [node('p0', 1, 50_000, C.P_SUN, 0.01, 0)],
    }
    // A new body: radius 0 and mass 0, as the springs start.
    sun.children.push({ id: 'new', level: 1, radius: 0, mu: 0, e: C.E_MAX, start: 9, children: [] })
    const placed = placeChildren(sun, sun.mu)
    expect(Number.isFinite(placed[1]!.a)).toBe(true)
    expect(placed[1]!.a).toBeGreaterThan(placed[0]!.a)
    expectNoOverlap(sun)
  })

  it('a parent with mass 0 gives finite slots to its children', () => {
    const p: LayoutNode = {
      id: 'p',
      level: 1,
      radius: 0,
      mu: 0,
      e: 0,
      start: 0,
      children: [{ id: 'm', level: 2, radius: 0, mu: 0, e: 0.01, start: 1, children: [] }],
    }
    const placed = placeChildren(p, 0)
    expect(Number.isFinite(placed[0]!.a)).toBe(true)
    expect(placed[0]!.a).toBeGreaterThan(0)
  })

  it('layout stays compact', () => {
    const six = outerA(settledTree(sixMix()))
    const twenty = outerA(settledTree(twentyHeavy()))
    expect(six).toBeLessThanOrEqual(3 * C.A_LEVEL[1]!)
    expect(twenty).toBeLessThanOrEqual(18 * C.A_LEVEL[1]!)

    const tree = settledTree(example6p8m())
    const withMoons = tree.children.filter((p) => p.children.length > 0)
    expect(withMoons).toHaveLength(3)
    expect(withMoons.reduce((n, p) => n + p.children.length, 0)).toBe(8)
    for (const p of withMoons) {
      const periods = childPeriods(p)
      expect(periods[0]!).toBeGreaterThanOrEqual(5)
      expect(periods[0]!).toBeLessThanOrEqual(20)
      for (const t of periods) expect(t).toBeLessThan(60)
    }
  })
})
