// @vitest-environment jsdom
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import type { AgentRow } from '../../../plugin/contract/snapshot'
import { createLabels, layoutLabels, type LabelItem } from '../../src/render/labels'
import { applySnapshot, createWorld, stepWorld } from '../../../plugin/sim/system'
import { emptySession } from '../../../plugin/contract/snapshot'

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

  describe('measure', () => {
    const opts = { selected: null, hovered: null, zoomNear: false, size: { w: 800, h: 600 }, pxPerUnit: () => 1 }
    /** Count size reads, and give connected nodes a real size. */
    const spySize = (onRead: (el: HTMLElement) => void = () => {}) => {
      const reads: HTMLElement[] = []
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>
      const old = {
        w: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth'),
        h: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight'),
      }
      Object.defineProperty(proto, 'offsetWidth', {
        configurable: true,
        get(this: HTMLElement) {
          reads.push(this)
          onRead(this)
          return this.isConnected && this.style.display !== 'none' ? 120 : 0
        },
      })
      Object.defineProperty(proto, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) {
          return this.isConnected && this.style.display !== 'none' ? 30 : 0
        },
      })
      const restore = () => {
        if (old.w) Object.defineProperty(proto, 'offsetWidth', old.w)
        else delete proto.offsetWidth
        if (old.h) Object.defineProperty(proto, 'offsetHeight', old.h)
        else delete proto.offsetHeight
      }
      return { reads, restore }
    }

    it('does not measure a label that is not in the page or is hidden, and keeps its estimate', () => {
      const spy = spySize()
      try {
        const w = worldWith([{ id: 'main', parentId: null }, { id: 'p' }])
        const { scene, camera } = make()
        const labels = createLabels({ scene, camera })
        for (let i = 0; i < 3; i++) labels.sync(w, pos(w), 0, opts)
        expect(spy.reads).toHaveLength(0)
        const el = labels.element('p')!
        document.body.append(el)
        el.style.display = 'none'
        for (let i = 0; i < 3; i++) labels.sync(w, pos(w), 0, opts)
        expect(spy.reads.filter((r) => r === el)).toHaveLength(0)
        // Shown again: it is measured one time.
        el.style.display = ''
        labels.sync(w, pos(w), 0, opts)
        labels.sync(w, pos(w), 0, opts)
        expect(spy.reads.filter((r) => r === el)).toHaveLength(1)
        el.remove()
      } finally {
        spy.restore()
      }
    })

    it('writes the text of every label before it reads any size', () => {
      const seen: string[] = []
      let labels: ReturnType<typeof createLabels> | null = null
      let isWatching = false
      const spy = spySize(() => {
        if (isWatching) for (const id of ['p', 'q']) seen.push(labels!.element(id)?.textContent ?? '')
      })
      try {
        const w = worldWith([{ id: 'main', parentId: null }, { id: 'p' }, { id: 'q' }])
        const { scene, camera } = make()
        labels = createLabels({ scene, camera })
        labels.sync(w, pos(w), 0, opts)
        for (const id of ['p', 'q']) document.body.append(labels.element(id)!)
        isWatching = true
        labels.sync(w, pos(w), 60_000, opts)
        expect(seen.length).toBeGreaterThan(0)
        for (const t of seen) expect(t).toContain('1m')
        for (const id of ['p', 'q']) labels.element(id)!.remove()
      } finally {
        spy.restore()
      }
    })

    it('makes no DOM write after the first size read in a frame', () => {
      let labels: ReturnType<typeof createLabels> | null = null
      let atRead: Array<[string, string]> | null = null
      const state = (): Array<[string, string]> =>
        ['p', 'q'].map((id) => [labels!.element(id)!.className, labels!.element(id)!.style.marginLeft])
      const spy = spySize(() => {
        if (atRead === null && labels !== null && labels.element('q')) atRead = state()
      })
      try {
        const w = worldWith([{ id: 'main', parentId: null }, { id: 'p' }, { id: 'q' }])
        const { scene, camera } = make()
        labels = createLabels({ scene, camera })
        labels.sync(w, pos(w), 0, opts)
        for (const id of ['p', 'q']) document.body.append(labels.element(id)!)
        atRead = null
        // The text changes (age), so the labels are measured, and p becomes the focus.
        labels.sync(w, pos(w), 60_000, { ...opts, selected: 'p' })
        expect(atRead).not.toBeNull()
        expect(state()).toEqual(atRead)
        expect(labels.element('p')!.classList.contains('focus')).toBe(true)
        for (const id of ['p', 'q']) labels.element(id)!.remove()
      } finally {
        spy.restore()
      }
    })
  })
})
