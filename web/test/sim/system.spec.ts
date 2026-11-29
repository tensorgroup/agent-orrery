import { describe, expect, it } from 'vitest'
import { emptySession, type Snapshot, type Status } from '../../../plugin/contract/snapshot'
import { C } from '../../../plugin/sim/constants'
import { meanMotion } from '../../../plugin/sim/kepler'
import { displayRadius } from '../../../plugin/sim/mass'
import {
  applySnapshot,
  buildTree,
  createWorld,
  stepWorld,
  subtreeMass,
  trailArcDeg,
  wobbleOffset,
  type Body,
  type Vec3,
  type World,
} from '../../../plugin/sim/system'
import { example6p8m, row, sixMix } from '../fixtures/systems'

const INC_MAX = (C.INC_MAX_DEG * Math.PI) / 180

function settle(w: World, seconds: number, dt = 0.1): World {
  for (let t = 0; t < seconds - 1e-9; t += dt) stepWorld(w, dt)
  return w
}

function worldOf(s: Snapshot, seconds = 20): World {
  return settle(applySnapshot(createWorld(), s), seconds)
}

function body(w: World, id: string): Body {
  const b = w.bodies.get(id)
  if (!b) throw new Error(`no body ${id}`)
  return b
}

function setStatus(s: Snapshot, id: string, status: Status): Snapshot {
  return { ...s, agents: s.agents.map((r) => (r.id === id ? { ...r, status } : r)) }
}

function without(s: Snapshot, id: string): Snapshot {
  return { ...s, agents: s.agents.filter((r) => r.id !== id) }
}

const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
const len = (p: Vec3) => Math.hypot(p[0], p[1], p[2])

/** Position of a body relative to its parent body's world position. */
function rel(w: World, b: Body): Vec3 {
  return b.parentId ? sub(b.bary, body(w, b.parentId).world) : b.bary
}

function siblings(w: World, parentId: string): Body[] {
  return [...w.bodies.values()]
    .filter((b) => b.parentId === parentId)
    .sort((p, q) => p.row.start - q.row.start)
}

function massMoment(w: World): number {
  const m: Vec3 = [0, 0, 0]
  for (const b of w.bodies.values()) for (let k = 0; k < 3; k++) m[k]! += b.mu.x * b.world[k]!
  return len(m)
}

/** example-6p8m plus a heavy moon on the lightest planet. */
function withHeavyMoon(): Snapshot {
  const s = example6p8m()
  s.agents.push(row('heavy', 'p1', 900_000, { start: 50_000 }))
  return s
}

describe('system', () => {
  it('barycenter is at the origin', () => {
    const w = applySnapshot(createWorld(), withHeavyMoon())
    expect(body(w, 'main').mu.x).toBe(C.P_SUN)
    for (const t of [0.05, 0.5, 2, 10]) {
      settle(w, t)
      expect(massMoment(w)).toBeLessThan(1e-9)
    }
    // The barycenter sum is not trivial: the sun moves.
    expect(len(body(w, 'main').world)).toBeGreaterThan(1e-4)
    expect(subtreeMass(w, 'main')).toBeCloseTo(
      [...w.bodies.values()].reduce((n, b) => n + b.mu.x, 0),
      12,
    )
  })

  it('positions are continuous', () => {
    const s = example6p8m()
    const base = worldOf(s)
    const big: Snapshot = { ...s, agents: s.agents.map((r) => ({ ...r, tokens: (r.tokens ?? 0) * 10 })) }
    applySnapshot(base, big)
    const step = (dt: number) => {
      const w = structuredClone(base)
      const before = new Map([...w.bodies].map(([id, b]) => [id, [...b.world] as Vec3]))
      stepWorld(w, dt)
      return { w, before }
    }
    const one = step(0.016)
    const half = step(0.008)
    expect(one.w.bodies.size).toBe(15)
    for (const b of one.w.bodies.values()) {
      const moved = len(sub(b.world, one.before.get(b.id)!))
      const da = Math.abs(b.slot - b.a.x)
      const bound = b.nu * b.a.x * 0.016 + C.A_OMEGA * da * 0.016 * 1.2 + 0.05
      expect(moved).toBeLessThanOrEqual(bound)
      const h = half.w.bodies.get(b.id)!
      const movedHalf = len(sub(h.world, half.before.get(b.id)!))
      // The sun's step comes from mass springs that start at rest, so it scales as dt²; a jump gives a ratio near 1.
      if (moved > 1e-6 && b.nu > 0) expect(Math.abs(movedHalf / moved - 0.5)).toBeLessThan(0.05)
      else if (moved > 1e-6) expect(movedHalf / moved).toBeLessThanOrEqual(0.55)
    }
  })

  it('applying a snapshot moves no body', () => {
    const s = example6p8m()
    const w = worldOf(s)
    const before = new Map([...w.bodies].map(([id, b]) => [id, [...b.world] as Vec3]))
    applySnapshot(w, { ...s, agents: s.agents.map((r) => ({ ...r, tokens: (r.tokens ?? 0) * 5 })) })
    expect(w.bodies.size).toBe(15)
    for (const b of w.bodies.values()) expect(len(sub(b.world, before.get(b.id)!))).toBeLessThan(1e-9)
  })

  it('no order change without new or ended bodies', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const s = example6p8m()
    const w = worldOf(s, 10)
    for (let k = 0; k < 30; k++) {
      applySnapshot(w, { ...s, agents: s.agents.map((r) => ({ ...r, tokens: Math.floor(rnd() * 1e6) })) })
      for (let i = 0; i < 10; i++) {
        stepWorld(w, 0.1)
        for (const p of ['main', 'p3', 'p5', 'p6']) {
          const kids = siblings(w, p)
          expect(kids.length).toBeGreaterThan(1)
          for (let j = 1; j < kids.length; j++) expect(kids[j]!.a.x).toBeGreaterThan(kids[j - 1]!.a.x)
        }
      }
    }
  })

  it("an inner body's removal moves outer bodies in within 5 s", () => {
    const s = sixMix()
    const w = worldOf(s)
    const outer = ['p3', 'p4', 'p5', 'p6']
    const old = new Map(outer.map((id) => [id, body(w, id).a.x]))
    applySnapshot(w, setStatus(s, 'p2', 'done'))
    const last = new Map(old)
    for (let i = 0; i < 50; i++) {
      stepWorld(w, 0.1)
      for (const id of outer) {
        const a = body(w, id).a.x
        expect(a).toBeLessThanOrEqual(last.get(id)! + 1e-12)
        last.set(id, a)
      }
    }
    for (const id of outer) {
      const b = body(w, id)
      const moved = old.get(id)! - b.slot
      expect(moved).toBeGreaterThan(1)
      expect(Math.abs(b.a.x - b.slot)).toBeLessThan(0.01 * moved)
    }
  })

  it('a resumed body comes back', () => {
    const s = sixMix()
    const w = worldOf(s)
    const b = body(w, 'p3')
    const a0 = b.a.x
    applySnapshot(w, setStatus(s, 'p3', 'done'))
    settle(w, 4)
    expect(b.phase).toBe('gone')
    applySnapshot(w, s)
    expect(body(w, 'p3')).toBe(b)
    expect(b.phase).toBe('orbit')
    // The body comes back at its slot, outside the inner orbits.
    const p2 = body(w, 'p2')
    const innerApo = p2.a.x * (1 + p2.el.e) + p2.extent
    for (let i = 0; i < 120; i++) {
      const r = rel(w, b)
      expect(Math.hypot(r[0], r[2]) - b.r.x).toBeGreaterThan(innerApo)
      stepWorld(w, 1 / 60)
    }
    settle(w, 10)
    expect(b.a.x).toBeCloseTo(a0, 3)
    expect(b.r.x).toBeCloseTo(displayRadius(50_000, 1), 3)
    expect(len(sub(rel(w, b), [0, 0, 0]))).toBeCloseTo(b.a.x, 0)
  })

  it('failed and stopped fade in place; done spirals', () => {
    let s = sixMix()
    const w = worldOf(s)
    const d0 = new Map(['p2', 'p4', 'p5'].map((id) => [id, len(rel(w, body(w, id)))]))
    s = setStatus(setStatus(setStatus(s, 'p2', 'failed'), 'p4', 'stopped'), 'p5', 'done')
    applySnapshot(w, s)
    expect(body(w, 'p2').phase).toBe('fade')
    expect(body(w, 'p4').phase).toBe('fade')
    expect(body(w, 'p5').phase).toBe('spiral')
    settle(w, 1)
    for (const id of ['p2', 'p4']) {
      const b = body(w, id)
      expect(Math.abs(len(rel(w, b)) - d0.get(id)!)).toBeLessThan(2 * C.E_MAX * b.a.x + 0.01)
    }
    settle(w, 0.6)
    expect(body(w, 'p2').phase).toBe('gone')
    expect(body(w, 'p4').phase).toBe('gone')
    expect(body(w, 'p5').phase).toBe('spiral')
    settle(w, 1.5)
    const p5 = body(w, 'p5')
    expect(p5.phase).toBe('gone')
    const r = rel(w, p5)
    expect(Math.hypot(r[0], r[2])).toBeLessThan(0.02 * d0.get('p5')!)
    expect(r[1]).toBeGreaterThan(body(w, 'main').r.x)
    expect(p5.r.x).toBeLessThan(0.01)
  })

  it('a missing row spirals, then the body is deleted', () => {
    const s = sixMix()
    const w = worldOf(s)
    applySnapshot(w, without(s, 'p3'))
    expect(body(w, 'p3').phase).toBe('spiral')
    settle(w, 1)
    applySnapshot(w, without(s, 'p3'))
    expect(w.bodies.has('p3')).toBe(true)
    settle(w, 2.5)
    expect(body(w, 'p3').phase).toBe('gone')
    applySnapshot(w, without(s, 'p3'))
    expect(w.bodies.has('p3')).toBe(false)
  })

  it('the done spiral crosses no inner orbit', () => {
    for (const [id, parent] of [
      ['p4', 'main'],
      ['m3', 'p3'],
    ] as const) {
      const s = example6p8m()
      const w = worldOf(s)
      const self = body(w, id)
      const inner = siblings(w, parent).filter((b) => b.a.x < self.a.x)
      expect(inner.length).toBeGreaterThan(1)
      const orbits = inner.map((b) => ({
        apo: b.a.x * (1 + b.el.e) + b.extent,
        top: b.a.x * (1 + b.el.e) * Math.sin(b.el.inc) + b.extent,
      }))
      expect(Math.max(...inner.map((b) => b.el.inc))).toBeLessThanOrEqual(INC_MAX)
      applySnapshot(w, setStatus(s, id, 'done'))
      let inside = 0
      // 175 steps of 1/60 s stay inside the 3 s spiral.
      for (let i = 0; i < 175; i++) {
        stepWorld(w, 1 / 60)
        const r = rel(w, self)
        const rho = Math.hypot(r[0], r[2])
        for (const o of orbits)
          if (rho - self.r.x < o.apo) {
            inside++
            expect(r[1] - self.r.x).toBeGreaterThan(o.top)
          }
      }
      expect(inside).toBeGreaterThan(0)
      expect(self.phase).toBe('spiral')
    }
  })

  it('an orphan attaches to the sun', () => {
    const s = sixMix()
    s.agents.push(row('x', 'ghost', 10_000, { start: 90_000 }))
    const w = worldOf(s, 5)
    const x = body(w, 'x')
    expect(x.parentId).toBe('main')
    expect(x.level).toBe(1)
    // The parent shows up: x moves into its frame with no jump.
    s.agents.push(row('ghost', 'main', 50_000, { start: 80_000 }))
    const before: Vec3 = [...x.world]
    applySnapshot(w, s)
    expect(x.parentId).toBe('ghost')
    expect(x.level).toBe(2)
    expect(len(sub(x.world, before))).toBeLessThan(1e-9)
    const prev: Vec3 = [...x.world]
    stepWorld(w, 0.016)
    expect(len(sub(x.world, prev))).toBeLessThan(0.3)
    expect(x.world.every(Number.isFinite)).toBe(true)
  })

  it('moons of a deleted planet attach to the sun', () => {
    const s = example6p8m()
    const w = worldOf(s, 5)
    const gone = without(s, 'p6')
    applySnapshot(w, gone)
    settle(w, 3.5)
    applySnapshot(w, gone)
    expect(w.bodies.has('p6')).toBe(false)
    const m7 = body(w, 'm7')
    expect(m7.parentId).toBe('main')
    expect(m7.level).toBe(1)
    const r0 = m7.r.x
    stepWorld(w, 0.016)
    expect(Math.abs(m7.r.x - r0)).toBeLessThan(0.05)
    settle(w, 10)
    expect(m7.a.x).toBeCloseTo(m7.slot, 2)
  })

  it("an ended planet's running moons move to the sun's system", () => {
    for (const status of ['done', 'failed'] as const) {
      const s = example6p8m()
      const w = worldOf(s)
      const moons = ['m1', 'm2', 'm3'].map((id) => body(w, id))
      const before = moons.map((m) => [...m.world] as Vec3)
      applySnapshot(w, setStatus(s, 'p3', status))
      moons.forEach((m, i) => {
        expect(m.parentId).toBe('main')
        expect(m.level).toBe(1)
        expect(len(sub(m.world, before[i]!))).toBeLessThan(1e-9)
      })
      settle(w, 15)
      expect(body(w, 'p3').phase).toBe('gone')
      const sun = body(w, 'main')
      const held = siblings(w, 'main')
        .filter((b) => b.phase === 'orbit')
        .sort((p, q) => p.a.x - q.a.x)
      for (const m of moons) {
        expect(m.phase).toBe('orbit')
        expect(held).toContain(m)
        expect(m.mu.x).toBeLessThan(sun.mu.x * C.Q_MAX)
        expect(m.a.x).toBeCloseTo(m.slot, 2)
      }
      for (let j = 1; j < held.length; j++) {
        const p = held[j - 1]!
        const q = held[j]!
        expect(q.a.x * (1 - q.el.e) - q.extent).toBeGreaterThan(p.a.x * (1 + p.el.e) + p.extent)
      }
    }
  })

  it('a revived parent gets its moons back', () => {
    const s = example6p8m()
    const w = worldOf(s)
    applySnapshot(w, setStatus(s, 'p3', 'done'))
    settle(w, 5)
    const moons = ['m1', 'm2', 'm3'].map((id) => body(w, id))
    const before = moons.map((m) => [...m.world] as Vec3)
    applySnapshot(w, s)
    const p3 = body(w, 'p3')
    expect(p3.phase).toBe('orbit')
    // p3 restarts with mass 0. Its residual mass (about 1e-8) leaves the barycenter, so the shift is not exactly 0.
    moons.forEach((m, i) => {
      expect(m.parentId).toBe('p3')
      expect(m.level).toBe(2)
      expect(len(sub(m.world, before[i]!))).toBeLessThan(1e-6)
    })
    settle(w, 15)
    for (const m of moons) {
      expect(m.mu.x).toBeLessThan(p3.mu.x)
      expect(m.a.x).toBeCloseTo(m.slot, 2)
    }
  })

  it('wobbleOffset takes a prebuilt tree', () => {
    const w = worldOf(withHeavyMoon())
    const t = buildTree(w)
    for (const id of w.bodies.keys()) expect(wobbleOffset(w, id, 20, t)).toEqual(wobbleOffset(w, id, 20))
  })

  it('a new body grows from radius 0 at its slot', () => {
    const s = sixMix()
    const w = worldOf(s)
    s.agents.push(row('p7', 'main', 60_000, { start: 99_000, status: 'forming' }))
    applySnapshot(w, s)
    const b = body(w, 'p7')
    expect(b.phase).toBe('forming')
    expect(b.r.x).toBe(0)
    expect(b.mu.x).toBe(0)
    expect(b.a.x).toBe(b.slot)
    expect(b.a.v).toBe(0)
    expect(b.slot).toBeGreaterThan(body(w, 'p6').a.x)
    settle(w, 2)
    expect(b.r.x).toBeGreaterThan(0.98 * displayRadius(60_000, 1))
    expect(b.phase).toBe('forming')
    applySnapshot(w, setStatus(s, 'p7', 'running'))
    stepWorld(w, 0.1)
    expect(b.phase).toBe('orbit')
  })

  it('a parent and its child can arrive together', () => {
    const s = sixMix()
    const w = worldOf(s, 5)
    s.agents.push(row('q', 'main', 20_000, { start: 99_000 }), row('qm', 'q', 5_000, { start: 99_500 }))
    applySnapshot(w, s)
    expect(body(w, 'qm').parentId).toBe('q')
    for (let i = 0; i < 30; i++) {
      for (const b of w.bodies.values()) {
        expect(b.world.every(Number.isFinite)).toBe(true)
        expect(Number.isFinite(b.a.x)).toBe(true)
      }
      stepWorld(w, 0.1)
    }
    expect(massMoment(w)).toBeLessThan(1e-9)
  })

  it('an empty session clears the world, and a new one starts', () => {
    const w = worldOf(example6p8m(), 5)
    for (let k = 0; k < 6; k++) {
      applySnapshot(w, emptySession(k))
      for (let i = 0; i < 10; i++) {
        stepWorld(w, 0.1)
        for (const b of w.bodies.values()) expect(b.world.every(Number.isFinite)).toBe(true)
      }
    }
    expect(w.bodies.size).toBe(0)
    applySnapshot(w, sixMix())
    settle(w, 5)
    expect(w.bodies.size).toBe(7)
    expect(body(w, 'p1').parentId).toBe('main')
    expect(massMoment(w)).toBeLessThan(1e-9)
  })

  it('the sun comes back after one empty snapshot', () => {
    const w = worldOf(sixMix(), 5)
    applySnapshot(w, emptySession(1))
    expect(body(w, 'main').phase).toBe('fade')
    settle(w, 1.2)
    applySnapshot(w, sixMix())
    settle(w, 5)
    const sun = body(w, 'main')
    expect(['forming', 'orbit']).toContain(sun.phase)
    expect(sun.r.x).toBeGreaterThan(0)
  })

  it('a gone sun comes back when its row is present again', () => {
    const w = worldOf(sixMix(), 5)
    applySnapshot(w, emptySession(1))
    settle(w, C.FADE_S + 1)
    expect(body(w, 'main').phase).toBe('gone')
    applySnapshot(w, sixMix())
    settle(w, 5)
    expect(['forming', 'orbit']).toContain(body(w, 'main').phase)
    expect(body(w, 'main').r.x).toBeGreaterThan(0)
  })

  it('dt is clamped', () => {
    const w1 = worldOf(sixMix(), 5)
    const w2 = structuredClone(w1)
    stepWorld(w1, 10)
    stepWorld(w2, C.DT_MAX)
    expect(w1.t).toBeCloseTo(w2.t, 12)
    for (const b of w1.bodies.values()) expect(len(sub(b.world, body(w2, b.id).world))).toBeLessThan(1e-12)
    // The clamp applies before the speed factor.
    const t0 = w1.t
    stepWorld(w1, 10, 2)
    expect(w1.t - t0).toBeCloseTo(2 * C.DT_MAX, 12)
  })

  it('the period floor slows a whole system by one factor', () => {
    // Two light moons on the lightest planet orbit faster than the floor.
    const s = example6p8m()
    s.agents.push(row('f1', 'p1', 1_000, { start: 60_000 }), row('f2', 'p1', 1_000, { start: 61_000 }))
    const w = worldOf(s)
    const p1 = body(w, 'p1')
    const fast = siblings(w, 'p1')
    const raw = fast.map((k) => meanMotion(k.level, p1.mu.x, k.mu.x, k.a.x))
    expect((2 * Math.PI) / raw[0]!).toBeLessThan(C.PERIOD_FLOOR_S[2]!)
    const f = fast[0]!.nu / raw[0]!
    expect(f).toBeLessThan(1)
    expect(fast[1]!.nu / raw[1]!).toBeCloseTo(f, 9)
    expect((2 * Math.PI) / fast[0]!.nu).toBeCloseTo(C.PERIOD_FLOOR_S[2]!, 9)
    for (const p of ['p3', 'p5', 'p6']) {
      const parent = body(w, p)
      const kids = siblings(w, p)
      const raw = kids.map((k) => meanMotion(k.level, parent.mu.x, k.mu.x, k.a.x))
      const f = kids[0]!.nu / raw[0]!
      kids.forEach((k, i) => expect(k.nu / raw[i]!).toBeCloseTo(f, 9))
      expect((2 * Math.PI) / kids[0]!.nu).toBeGreaterThanOrEqual(5)
      expect((2 * Math.PI) / kids[0]!.nu).toBeLessThanOrEqual(20)
      for (const k of kids) expect((2 * Math.PI) / k.nu).toBeLessThan(60)
    }
    for (const k of siblings(w, 'main')) expect(k.nu).toBeCloseTo(meanMotion(1, C.P_SUN, k.mu.x, k.a.x), 12)
  })

  it('trailArcDeg', () => {
    expect(trailArcDeg(0)).toBe(30)
    expect(trailArcDeg(10 * 60_000)).toBe(130)
    expect(trailArcDeg(2 * 3_600_000)).toBe(330)
  })

  it('wobble is clamped to a quarter of the first gap', () => {
    const w = worldOf(withHeavyMoon())
    for (const id of ['p1', 'p3', 'main']) {
      const b = body(w, id)
      const d = sub(b.world, b.bary)
      expect(len(d)).toBeGreaterThan(0)
      expect(len(sub(wobbleOffset(w, id, 1), d))).toBeLessThan(1e-12)
      const first = siblings(w, id)[0]!
      const gap = first.a.x * (1 - first.el.e) - first.extent - b.r.x
      const big = wobbleOffset(w, id, 1e9)
      expect(len(big)).toBeCloseTo(0.25 * gap, 9)
      expect(len(wobbleOffset(w, id))).toBeLessThanOrEqual(0.25 * gap + 1e-12)
    }
    expect(wobbleOffset(w, 'm1', 1e9)).toEqual([0, 0, 0])
  })
})
