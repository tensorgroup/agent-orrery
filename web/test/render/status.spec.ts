import { describe, expect, it } from 'vitest'
import { createBurstGate, labelOpacity, statusLook } from '../../src/render/status'

describe('statusLook', () => {
  it('dims waiting and idle, not waiting-children', () => {
    expect(statusLook('waiting').dim).toBeGreaterThan(0)
    expect(statusLook('idle').dim).toBeGreaterThan(0)
    expect(statusLook('waiting').cloudSpeed).toBeLessThan(1)
    expect(statusLook('idle').cloudSpeed).toBeLessThan(1)
    for (const s of ['waiting-children', 'running', 'forming'] as const) {
      expect(statusLook(s)).toEqual({ dim: 0, cloudSpeed: 1 })
    }
  })
  it('keeps the dim small', () => {
    expect(statusLook('idle').dim).toBeLessThanOrEqual(0.5)
  })
})

describe('burst rate', () => {
  it('is at most 3 a second', () => {
    const gate = createBurstGate()
    let n = 0
    for (let i = 0; i < 30; i++) if (gate.allow(i * 30)) n++ // 30 tries in 0.9 s
    expect(n).toBe(3)
  })
  it('lets bursts through again after a second', () => {
    const gate = createBurstGate()
    for (let i = 0; i < 3; i++) expect(gate.allow(i)).toBe(true)
    expect(gate.allow(500)).toBe(false)
    expect(gate.allow(1001)).toBe(true)
  })
})

describe('labelOpacity', () => {
  it('is 1 while the body is alive', () => {
    expect(labelOpacity({ phase: 'orbit', phaseT: 50 })).toBe(1)
    expect(labelOpacity({ phase: 'forming', phaseT: 0 })).toBe(1)
  })
  it('fades through the spiral and the fade, and is 0 at gone', () => {
    for (const phase of ['spiral', 'fade'] as const) {
      const a = labelOpacity({ phase, phaseT: 0 })
      const b = labelOpacity({ phase, phaseT: 1 })
      const c = labelOpacity({ phase, phaseT: 10 })
      expect(a).toBe(1)
      expect(b).toBeLessThan(a)
      expect(b).toBeGreaterThan(c)
      expect(c).toBe(0)
    }
    expect(labelOpacity({ phase: 'gone', phaseT: 0 })).toBe(0)
  })
})

describe('shared flash gate', () => {
  it('holds at 3 a second for lightning and bursts together', () => {
    const gate = createBurstGate()
    let lightning = 0
    let bursts = 0
    // Three xhigh planets ask for a bolt, and two bursts come, all inside one second.
    for (let i = 0; i < 6; i++) if (gate.allow(i * 100)) lightning++
    for (let i = 0; i < 2; i++) if (gate.allow(650 + i)) bursts++
    expect(lightning + bursts).toBe(3)
    expect(bursts).toBe(0)
  })
})
