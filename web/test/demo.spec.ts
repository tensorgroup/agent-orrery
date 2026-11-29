import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentRow, Snapshot } from '../../plugin/contract/snapshot'
import { createDemo, createLoadFixture, demoSnapshot, DEMO_LOOP_MS, RESUME_GAP_S } from '../src/data/demo'

const T0 = 1_800_000_000_000
const all = (seed: number, stepS = 1): Snapshot[] => {
  const out: Snapshot[] = []
  for (let s = 0; s < DEMO_LOOP_MS / 1000; s += stepS) out.push(demoSnapshot(seed, s * 1000, T0))
  return out
}
const rows = (snaps: Snapshot[]): AgentRow[] => snaps.flatMap((s) => s.agents)

afterEach(() => vi.useRealTimers())

describe('demo snapshots', () => {
  it('is repeatable for one seed', () => {
    expect(JSON.stringify(all(7))).toBe(JSON.stringify(all(7)))
    expect(JSON.stringify(all(7))).not.toBe(JSON.stringify(all(8)))
  })

  it('covers every family, effort and status within 5 minutes', () => {
    const r = rows(all(1))
    const models = new Set(r.map((a) => a.model ?? ''))
    for (const f of ['haiku', 'sonnet', 'opus', 'fable'])
      expect([...models].some((m) => m.includes(f))).toBe(true)
    expect([...models].some((m) => !/haiku|sonnet|opus|fable/.test(m))).toBe(true)
    expect(new Set(r.map((a) => a.effort))).toEqual(new Set(['low', 'medium', 'high', 'xhigh', 'max']))
    const statuses = new Set(r.map((a) => a.status))
    for (const s of ['forming', 'running', 'waiting', 'idle', 'waiting-children', 'done', 'failed', 'stopped'])
      expect(statuses.has(s as never)).toBe(true)
    const first = demoSnapshot(1, 0, T0)
    expect(first.session.depthLimit).toBe(3)
    const main = first.agents.find((a) => a.id === 'main')!
    expect(main).toMatchObject({ parentId: null, model: 'claude-opus-5-5', effort: 'high' })
  })

  it('has 5 planets, 6 moons on 3 planets at 200 s', () => {
    const last = demoSnapshot(1, 200_000, T0)
    const byId = new Map(last.agents.map((a) => [a.id, a]))
    const planets = last.agents.filter((a) => a.parentId === 'main')
    const moons = last.agents.filter((a) => a.parentId !== null && a.parentId !== 'main')
    expect(planets).toHaveLength(5)
    expect(moons).toHaveLength(6)
    expect(new Set(moons.filter((m) => byId.get(m.parentId!)!.parentId === 'main').map((m) => m.parentId)).size).toBe(3)
  })

  it('has a moon of a moon', () => {
    const s = demoSnapshot(1, 200_000, T0)
    const byId = new Map(s.agents.map((a) => [a.id, a]))
    const deep = s.agents.filter((a) => {
      const p = a.parentId ? byId.get(a.parentId) : undefined
      return p && p.parentId !== null && p.parentId !== 'main'
    })
    expect(deep.length).toBe(1)
  })

  it('a resumed agent keeps its id', () => {
    const endedAt = new Map<string, number>()
    let resumed = 0
    for (let s = 0; s < 300; s++) {
      const snap = demoSnapshot(1, s * 1000, T0)
      for (const a of snap.agents) {
        if (a.status === 'done' && !endedAt.has(a.id)) endedAt.set(a.id, s)
        else if (a.status === 'running' && endedAt.has(a.id)) {
          expect(s - endedAt.get(a.id)!).toBe(RESUME_GAP_S)
          expect(a.endedAt).toBeNull()
          resumed++
          endedAt.delete(a.id)
        }
      }
    }
    expect(resumed).toBe(1)
  })

  it('drops m2 10 s after it failed', () => {
    const at = (s: number) => demoSnapshot(1, s * 1000, T0).agents.find((a) => a.id.startsWith('m2'))
    expect(at(95)?.status).toBe('failed')
    expect(at(101)).toBeUndefined()
  })

  it('keeps the revive path of p4', () => {
    const at = (s: number) => demoSnapshot(1, s * 1000, T0).agents.find((a) => a.id.startsWith('p4'))
    expect(at(85)).toBeDefined()
    expect(at(89)?.status).toBe('running')
  })

  it('never shows a row 10 s or more after it ended', () => {
    for (const snap of all(1))
      for (const a of snap.agents)
        if (a.endedAt !== null) expect(snap.t - a.endedAt, a.id).toBeLessThan(10_000)
  })

  it('never lowers the session cost inside a loop, before the sun falls', () => {
    let prev = -1
    for (let s = 0; s <= 285; s++) {
      const c = demoSnapshot(1, s * 1000, T0).session.costUsd!
      expect(c, `${s} s`).toBeGreaterThanOrEqual(prev)
      prev = c
    }
  })

  it('shows a waiting body and an idle body at 180 s', () => {
    const s = demoSnapshot(1, 180_000, T0)
    expect(s.agents.some((a) => a.status === 'waiting')).toBe(true)
    expect(s.agents.some((a) => a.status === 'idle')).toBe(true)
  })

  it('ends every agent before the loop ends and uses fresh ids in each loop', () => {
    let prev = demoSnapshot(1, 0, T0)
    const idsByLoop: Set<string>[] = [new Set(), new Set()]
    for (let s = 1; s < 600; s++) {
      const cur = demoSnapshot(1, s * 1000, T0)
      const now = new Set(cur.agents.map((a) => a.id))
      for (const a of prev.agents) {
        if (a.id === 'main' || now.has(a.id)) continue
        expect(a.endedAt, a.id).not.toBeNull()
        expect(cur.t - a.endedAt!, a.id).toBeGreaterThanOrEqual(3000)
      }
      for (const a of cur.agents) if (a.id !== 'main') idsByLoop[Math.floor(s / 300)]!.add(a.id)
      prev = cur
    }
    expect(idsByLoop[0]!.size).toBeGreaterThan(10)
    for (const id of idsByLoop[1]!) expect(idsByLoop[0]!.has(id)).toBe(false)
  })

  it('grows tokens and loops after 5 minutes', () => {
    const a = demoSnapshot(1, 100_000, T0).agents.find((x) => x.id === 'main')!
    const b = demoSnapshot(1, 200_000, T0).agents.find((x) => x.id === 'main')!
    expect(b.tokens!).toBeGreaterThan(a.tokens!)
    expect(demoSnapshot(1, 0, T0).agents.map((x) => x.id)).toEqual(
      demoSnapshot(1, DEMO_LOOP_MS, T0).agents.map((x) => x.id),
    )
  })
})

describe('demo source', () => {
  it('reports live and emits one snapshot per demo second', () => {
    vi.useFakeTimers()
    let now = T0
    const src = createDemo({ seed: 1, now: () => now })
    const snaps: Snapshot[] = []
    const states: string[] = []
    const stop = src.subscribe((s) => snaps.push(s), (c) => states.push(c))
    expect(states).toEqual(['live'])
    expect(snaps).toHaveLength(1)
    vi.advanceTimersByTime(500)
    expect(snaps).toHaveLength(1)
    now += 1000
    vi.advanceTimersByTime(200)
    expect(snaps).toHaveLength(2)
    expect(snaps[1]!.t).toBe(T0 + 1000)
    stop()
    now += 5000
    vi.advanceTimersByTime(1000)
    expect(snaps).toHaveLength(2)
  })
})

describe('load fixture', () => {
  it('has n active bodies', () => {
    for (const n of [1, 5, 40, 200]) {
      const s = createLoadFixture(n)
      const bodies = s.agents.filter((a) => a.parentId !== null)
      expect(bodies).toHaveLength(n)
      expect(bodies.every((a) => a.status === 'running')).toBe(true)
      expect(new Set(s.agents.map((a) => a.id)).size).toBe(n + 1)
    }
    const s = createLoadFixture(40)
    expect(s.agents.some((a) => a.parentId !== null && a.parentId !== 'main')).toBe(true)
    expect(createLoadFixture(0).agents).toHaveLength(1)
  })
})
