import { describe, expect, it } from 'vitest'
import { emptySession, type AgentRow } from '../../../plugin/contract/snapshot'
import { pickOccluders, shadowFactor } from '../../src/render/eclipse'
import { applySnapshot, createWorld, stepWorld } from '../../../plugin/sim/system'

function row(id: string, parentId: string | null, start = 0): AgentRow {
  return {
    id, parentId, name: id, label: '', model: 'claude-sonnet-5-5', effort: 'high',
    tokens: 50_000, window: 200_000, start, endedAt: null, status: 'running',
  }
}

function system() {
  const w = createWorld()
  applySnapshot(w, {
    ...emptySession(0),
    // m1 comes first in the list but starts later, so it takes the outer slot.
    agents: [row('main', null), row('p', 'main'), row('q', 'main'), row('m1', 'p', 10), row('m2', 'p', 0)],
  })
  stepWorld(w, 0.1)
  return w
}

describe('pickOccluders', () => {
  it('pickOccluders gives a planet its moons, not the sun', () => {
    const ids = pickOccluders(system(), 'p').map((b) => b.id)
    expect(ids.sort()).toEqual(['m1', 'm2'])
  })

  it('pickOccluders gives a moon its planet', () => {
    const ids = pickOccluders(system(), 'm1').map((b) => b.id)
    expect(ids).toEqual(['p'])
  })

  it('sorts the occluders nearest first', () => {
    const w = system()
    const at = w.bodies.get('p')!.world
    const d = (id: string) => {
      const q = w.bodies.get(id)!.world
      return Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2])
    }
    const ids = pickOccluders(w, 'p').map((b) => b.id)
    expect(d('m2')).toBeLessThan(d('m1'))
    expect(ids).toEqual(['m2', 'm1'])
  })

  it('keeps at most max occluders', () => {
    expect(pickOccluders(system(), 'p', 1)).toHaveLength(1)
  })
})

describe('shadowFactor', () => {
  const sun: [number, number, number] = [100, 0, 0]
  const sunR = 5 // angular radius about 0.05 rad from the origin
  const occ = [{ c: [10, 0, 0] as [number, number, number], r: 1 }] // about 0.1 rad

  it('shadowFactor is 0 in the umbra, 1 far away, between in the penumbra', () => {
    expect(shadowFactor([0, 0, 0], sun, sunR, occ)).toBeCloseTo(0, 6)
    expect(shadowFactor([0, 50, 0], sun, sunR, occ)).toBe(1)
    const pen = shadowFactor([0, 1, 0], sun, sunR, occ)
    expect(pen).toBeGreaterThan(0)
    expect(pen).toBeLessThan(1)
  })

  it('is 1 when the occluder is behind the point', () => {
    expect(shadowFactor([20, 0, 0], sun, sunR, occ)).toBe(1)
  })

  it('is 1 with no occluders', () => {
    expect(shadowFactor([0, 0, 0], sun, sunR, [])).toBe(1)
  })
})
