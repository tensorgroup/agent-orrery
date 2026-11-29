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
  it('keeps one slot a second for status bursts when lightning asks first', () => {
    const gate = createBurstGate()
    let lightning = 0
    let bursts = 0
    // Three xhigh planets ask for a bolt, and two bursts come, all inside one second.
    for (let i = 0; i < 6; i++) if (gate.allow(i * 100, 1)) lightning++
    for (let i = 0; i < 2; i++) if (gate.allow(650 + i)) bursts++
    expect(lightning).toBe(2)
    expect(bursts).toBe(1)
    expect(lightning + bursts).toBe(3)
  })
  it('gives lightning no slot when status bursts used two', () => {
    const gate = createBurstGate()
    expect(gate.allow(0)).toBe(true)
    expect(gate.allow(1)).toBe(true)
    expect(gate.allow(2, 1)).toBe(false)
    expect(gate.allow(3)).toBe(true)
  })
})

describe('status bursts', () => {
  it('fire no failed burst when the sun fades with a running row', async () => {
    const THREE = await import('three')
    const { createStatusFx } = await import('../../src/render/status')
    const { applySnapshot, createWorld } = await import('../../../plugin/sim/system')
    const { emptySession } = await import('../../../plugin/contract/snapshot')
    const { row, snapshot } = await import('../fixtures/systems')
    const scene = new THREE.Scene()
    const fx = createStatusFx(scene, { flashes: true, gate: createBurstGate() })
    const w = applySnapshot(createWorld(), snapshot([row('main', null, 120_000)]))
    w.bodies.get('main')!.r.x = 1
    const pos = new Map([['main', new THREE.Vector3()]])
    fx.sync(w, pos, 0)
    applySnapshot(w, emptySession(1))
    expect(w.bodies.get('main')!.phase).toBe('fade')
    fx.sync(w, pos, 100)
    expect(scene.children.length).toBe(0)
    fx.dispose()
  })
})

describe('stopped burst', () => {
  it('does not use the flash gate', async () => {
    const THREE = await import('three')
    const { createStatusFx } = await import('../../src/render/status')
    const gate = createBurstGate()
    for (let i = 0; i < 3; i++) gate.allow(i)
    const fx = createStatusFx(new THREE.Scene(), { flashes: true, gate })
    expect(fx.burst('failed', new THREE.Vector3(), 1, 10)).toBe(false)
    expect(fx.burst('stopped', new THREE.Vector3(), 1, 10)).toBe(true)
    fx.dispose()
  })
  it('stopped burst uses NormalBlending under 1.0', async () => {
    const THREE = await import('three')
    const { createStatusFx } = await import('../../src/render/status')
    const matOf = (kind: 'done' | 'failed' | 'stopped'): InstanceType<typeof THREE.MeshBasicMaterial> => {
      const scene = new THREE.Scene()
      const fx = createStatusFx(scene, { flashes: true, gate: createBurstGate() })
      expect(fx.burst(kind, new THREE.Vector3(), 1, 0)).toBe(true)
      const mesh = scene.children[0] as InstanceType<typeof THREE.Mesh>
      return mesh.material as InstanceType<typeof THREE.MeshBasicMaterial>
    }
    const stopped = matOf('stopped')
    expect(stopped.blending).toBe(THREE.NormalBlending)
    expect(Math.max(stopped.color.r, stopped.color.g, stopped.color.b)).toBeLessThan(1)
    expect(matOf('failed').blending).toBe(THREE.AdditiveBlending)
    expect(matOf('done').blending).toBe(THREE.AdditiveBlending)
  })
})

describe('formingGlow', () => {
  it('starts at 1, fades out over the forming time, and is 0 in orbit', async () => {
    const { formingGlow } = await import('../../src/render/status')
    const { C } = await import('../../../plugin/sim/constants')
    const running = { status: 'running' as const }
    expect(formingGlow({ phase: 'forming', phaseT: 0, row: running })).toBe(1)
    const mid = formingGlow({ phase: 'forming', phaseT: C.FORM_S / 2, row: running })
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(1)
    expect(formingGlow({ phase: 'forming', phaseT: C.FORM_S, row: running })).toBe(0)
    for (const phase of ['orbit', 'spiral', 'fade', 'gone'] as const) expect(formingGlow({ phase, phaseT: 0, row: running })).toBe(0)
  })
  it('keeps a soft glow while the row is still forming', async () => {
    const { formingGlow } = await import('../../src/render/status')
    expect(formingGlow({ phase: 'forming', phaseT: 30, row: { status: 'forming' } })).toBeGreaterThan(0.3)
  })
  it('adds one glow sprite for a forming planet, below the bloom threshold, and removes it in orbit', async () => {
    const THREE = await import('three')
    const { createStatusFx } = await import('../../src/render/status')
    const { applySnapshot, createWorld, stepWorld } = await import('../../../plugin/sim/system')
    const { row, snapshot } = await import('../fixtures/systems')
    const scene = new THREE.Scene()
    const fx = createStatusFx(scene, { flashes: true, gate: createBurstGate() })
    const w = applySnapshot(createWorld(), snapshot([row('main', null, 120_000), row('p', 'main', 50_000)]))
    const pos = new Map([...w.bodies.keys()].map((id) => [id, new THREE.Vector3()]))
    fx.sync(w, pos, 0)
    const glows = scene.children.filter((c) => c instanceof THREE.Sprite) as InstanceType<typeof THREE.Sprite>[]
    expect(glows).toHaveLength(1)
    const mat = glows[0]!.material
    expect(mat.blending).toBe(THREE.NormalBlending)
    expect(Math.max(mat.color.r, mat.color.g, mat.color.b)).toBeLessThan(1.2)
    for (let i = 0; i < 40; i++) stepWorld(w, 0.1)
    expect(w.bodies.get('p')!.phase).toBe('orbit')
    for (let t = 100; t <= 3000; t += 100) fx.sync(w, pos, t)
    expect(scene.children.filter((c) => c instanceof THREE.Sprite)).toHaveLength(0)
    fx.dispose()
  })
})
