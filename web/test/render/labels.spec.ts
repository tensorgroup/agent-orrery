// @vitest-environment jsdom
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import type { AgentRow } from '../../../contract/snapshot'
import { createLabels, layoutLabels, type LabelItem } from '../../src/render/labels'
import { applySnapshot, createWorld, stepWorld } from '../../src/sim/system'
import { emptySession } from '../../../contract/snapshot'

const item = (id: string, x: number, y: number, depth: number, extra: Partial<LabelItem> = {}): LabelItem => ({
  id, x, y, depth, w: 100, h: 30, isMoon: false, isFocus: false, ...extra,
})

describe('layoutLabels', () => {
  it('hides moons unless focused or zoomed', () => {
    const items = [item('p', 0, 0, 5), item('m', 300, 0, 5, { isMoon: true }), item('f', 600, 0, 5, { isMoon: true, isFocus: true })]
    expect([...layoutLabels(items, false)].sort()).toEqual(['f', 'p'])
    expect([...layoutLabels(items, true)].sort()).toEqual(['f', 'm', 'p'])
  })
  it('lets the nearer label win an overlap', () => {
    const shown = layoutLabels([item('far', 0, 0, 9), item('near', 50, 10, 3)], false)
    expect([...shown]).toEqual(['near'])
  })
  it('keeps labels that do not overlap', () => {
    const shown = layoutLabels([item('a', 0, 0, 1), item('b', 0, 40, 2), item('c', 120, 0, 3)], false)
    expect(shown.size).toBe(3)
  })
  it('lets the focus label win over a nearer one', () => {
    const shown = layoutLabels([item('near', 0, 0, 1), item('focus', 40, 0, 9, { isFocus: true })], false)
    expect([...shown]).toEqual(['focus'])
  })
})

function worldWith(rows: Partial<AgentRow>[]) {
  const w = createWorld()
  const base = { label: '', model: 'claude-sonnet-5-5', effort: 'high', tokens: 50_000, window: 200_000, start: 0, endedAt: null, status: 'running' as const }
  const s = { ...emptySession(0), agents: rows.map((r) => ({ ...base, name: r.id!, parentId: 'main', ...r }) as AgentRow) }
  applySnapshot(w, s)
  for (let i = 0; i < 40; i++) stepWorld(w, 0.1) // the radius grows from 0
  return w
}

describe('createLabels', () => {
  const evil = '<img src=x onerror=alert(1)>'
  const make = () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 100)
    camera.position.set(0, 0, 10)
    camera.updateMatrixWorld(true)
    return { scene, camera }
  }
  const pos = (w: ReturnType<typeof worldWith>) => new Map([...w.bodies.keys()].map((id) => [id, new THREE.Vector3()]))

  it('writes the name as text, never as markup', () => {
    const w = worldWith([{ id: 'main', parentId: null, name: 'main' }, { id: 'p', name: evil }])
    const { scene, camera } = make()
    const labels = createLabels({ scene, camera })
    labels.sync(w, pos(w), 60_000, { selected: null, hovered: null, zoomNear: false, size: { w: 800, h: 600 }, pxPerUnit: () => 1 })
    const el = labels.element('p')!
    expect(el.querySelector('img')).toBeNull()
    expect(el.textContent).toContain(evil)
    expect(el.textContent).toContain('Sonnet 5.5')
    expect(el.textContent).toContain('25%')
    expect(el.textContent).toContain('1m')
  })
  it('shows a numeric effort as text, and no effort text for a name', () => {
    const w = worldWith([{ id: 'main', parentId: null }, { id: 'p', effort: 42 }, { id: 'q', effort: 'high' }])
    const { scene, camera } = make()
    const labels = createLabels({ scene, camera })
    labels.sync(w, pos(w), 0, { selected: null, hovered: null, zoomNear: false, size: { w: 800, h: 600 }, pxPerUnit: () => 1 })
    expect(labels.element('p')!.textContent).toContain('effort 42')
    expect(labels.element('q')!.textContent).not.toContain('effort')
  })
  it('removes the DOM node on remove(id)', () => {
    const w = worldWith([{ id: 'main', parentId: null }, { id: 'p' }])
    const { scene, camera } = make()
    const labels = createLabels({ scene, camera })
    labels.sync(w, pos(w), 0, { selected: null, hovered: null, zoomNear: false, size: { w: 800, h: 600 }, pxPerUnit: () => 1 })
    const el = labels.element('p')!
    document.body.append(el)
    labels.remove('p')
    expect(el.isConnected).toBe(false)
    expect(labels.element('p')).toBeUndefined()
  })
  it('removes the label of a gone body', () => {
    const w = worldWith([{ id: 'main', parentId: null }, { id: 'p' }])
    const { scene, camera } = make()
    const labels = createLabels({ scene, camera })
    const opts = { selected: null, hovered: null, zoomNear: false, size: { w: 800, h: 600 }, pxPerUnit: () => 1 }
    labels.sync(w, pos(w), 0, opts)
    w.bodies.get('p')!.phase = 'gone'
    labels.sync(w, pos(w), 0, opts)
    expect(labels.element('p')).toBeUndefined()
  })
})
