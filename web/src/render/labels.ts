// Labels: name, model, age and fill. They are CSS2D objects, and all text goes through textContent.
import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { fmtAge, fmtPct, modelLabel } from '../../../plugin/sim/format'
import { isSunBody } from './bodies'
import { labelOpacity } from './status'
import { R } from './constants'
import type { Body, World } from '../../../plugin/sim/system'

export type LabelItem = {
  id: string
  /** Top left corner on screen, in pixels. */
  x: number
  y: number
  /** Distance from the camera. A smaller value is nearer. */
  depth: number
  w: number
  h: number
  isMoon: boolean
  isFocus: boolean
}

const overlap = (a: LabelItem, b: LabelItem): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * The ids that show a label. A moon shows only when it is the focus or the view is close.
 * The focus wins first, then the nearer label. A label that overlaps a shown label hides.
 */
export function layoutLabels(items: readonly LabelItem[], zoomNear: boolean): Set<string> {
  const order = items
    .filter((i) => !i.isMoon || i.isFocus || zoomNear)
    .sort((a, b) => Number(b.isFocus) - Number(a.isFocus) || a.depth - b.depth)
  const shown: LabelItem[] = []
  for (const it of order) if (!shown.some((s) => overlap(s, it))) shown.push(it)
  return new Set(shown.map((s) => s.id))
}

export type LabelStage = { scene: THREE.Scene; camera: THREE.PerspectiveCamera }

export type LabelOpts = {
  selected: string | null
  hovered: string | null
  zoomNear: boolean
  /** The size of the stage in CSS pixels. */
  size: { w: number; h: number }
  /** CSS pixels for one world unit at a point. */
  pxPerUnit(p: THREE.Vector3): number
  /** The gauge ring radius on screen, if the body has one. */
  ringPx?(id: string): number | undefined
}

export type LabelsView = {
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>, nowMs: number, o: LabelOpts): void
  /** The DOM node of a label. */
  element(id: string): HTMLElement | undefined
  remove(id: string): void
  dispose(): void
}

type Entry = {
  obj: CSS2DObject
  el: HTMLElement
  name: HTMLElement
  info: HTMLElement
  size: { w: number; h: number }
  /** True when the text changed since the last real size, or no real size was read yet. */
  stale: boolean
  /** True once a real size was read. Until then the size is a guess from the text length. */
  hasSize: boolean
  opacity: string
  margin: string
  focus: boolean
}

const GUESS_CHAR_PX = 7

function makeEntry(): Entry {
  const el = document.createElement('div')
  el.className = 'orrery-label'
  const name = document.createElement('div')
  name.className = 'orrery-label-name'
  const info = document.createElement('div')
  info.className = 'orrery-label-info'
  el.append(name, info)
  const obj = new CSS2DObject(el)
  obj.center.set(0, 0.5)
  return { obj, el, name, info, size: { w: 0, h: 0 }, stale: true, hasSize: false, opacity: '', margin: '', focus: false }
}

/** A size from the text length, for a label that cannot be measured now. */
function guessSize(e: Entry): void {
  e.size.w = GUESS_CHAR_PX * Math.max(e.name.textContent!.length, e.info.textContent!.length) + 8
  e.size.h = 2 * R.LABEL_HALF_H_PX
}

/** A label has a real size only when it is in the page and shown. CSS2DRenderer hides with display none. */
const canMeasure = (e: Entry): boolean => e.el.isConnected && e.el.style.display !== 'none'

const tmp = new THREE.Vector3()

export function createLabels(stage: LabelStage): LabelsView {
  const entries = new Map<string, Entry>()

  const remove = (id: string): void => {
    const e = entries.get(id)
    if (!e) return
    e.obj.removeFromParent()
    e.el.remove()
    entries.delete(id)
  }

  /** Write the text. It returns true when the text changed, so the caller measures again. */
  const write = (e: Entry, b: Body, nowMs: number): boolean => {
    const age = fmtAge(nowMs - b.row.start)
    // A numeric effort has no ticks. The label shows it as text.
    const effort = typeof b.row.effort === 'number' ? ` · effort ${b.row.effort}` : ''
    const text = `${modelLabel(b.row.model)} · ${age} · ${fmtPct(b.row.tokens, b.row.window)}${effort}`
    let changed = false
    if (e.name.textContent !== b.row.name) (e.name.textContent = b.row.name), (changed = true)
    if (e.info.textContent !== text) (e.info.textContent = text), (changed = true)
    return changed
  }

  return {
    sync(w, pos, nowMs, o) {
      for (const id of [...entries.keys()]) {
        const b = w.bodies.get(id)
        if (!b || b.phase === 'gone') remove(id)
      }
      // Pass 1, DOM writes only: text, opacity, margin and the focus class. Reading a size
      // after a write forces a layout, so no write comes after the reads in pass 2.
      const shown: Array<{ b: Body; e: Entry; p: THREE.Vector3; sx: number; sy: number; off: number; left: boolean }> = []
      for (const b of w.bodies.values()) {
        if (b.phase === 'gone') continue
        const p = pos.get(b.id)
        if (!p || !(b.r.x > 1e-4)) continue
        let e = entries.get(b.id)
        if (!e) {
          e = makeEntry()
          entries.set(b.id, e)
          stage.scene.add(e.obj)
        }
        if (write(e, b, nowMs)) {
          e.stale = true
          // Until a real size is read, use a guess from the text length.
          if (!e.hasSize) guessSize(e)
        }
        const op = String(Math.round(labelOpacity(b) * 100) / 100)
        if (op !== e.opacity) {
          e.opacity = op
          e.el.style.opacity = op
        }
        if (Number(op) < 0.02) continue
        e.obj.position.copy(p)
        // Screen position of the body.
        tmp.copy(p).project(stage.camera)
        if (tmp.z < -1 || tmp.z > 1) continue
        const sx = ((tmp.x + 1) / 2) * o.size.w
        const sy = ((1 - tmp.y) / 2) * o.size.h
        const ring = o.ringPx?.(b.id) ?? R.GAUGE_MIN_PX
        const off = ring + R.GAUGE_PAD_PX * 0.5 + R.LABEL_GAP_PX
        // A label that would leave the stage goes to the left side of its body. The side uses
        // the last known size; a new size shows in the next frame.
        const left = sx + off + e.size.w > o.size.w && sx - off - e.size.w >= 0
        const margin = `${Math.round(left ? -off : off)}px`
        if (margin !== e.margin) {
          e.margin = margin
          e.el.style.marginLeft = margin
        }
        shown.push({ b, e, p, sx, sy, off, left })
      }
      for (const [id, e] of entries) {
        const focus = id === o.selected || id === o.hovered
        if (focus !== e.focus) {
          e.focus = focus
          e.el.classList.toggle('focus', focus)
        }
      }
      // Pass 2, DOM reads only: measure a label when its text changed and it is in the page
      // and shown. A hidden label keeps its estimate and is measured when it shows again.
      for (const { e } of shown) {
        if (!e.stale || !canMeasure(e)) continue
        const mw = e.el.offsetWidth
        const mh = e.el.offsetHeight
        if (mw > 0 && mh > 0) {
          e.size.w = mw
          e.size.h = mh
          e.stale = false
          e.hasSize = true
        }
      }
      // Pass 3: layout. It sets only three.js fields (center, visible), no DOM.
      const items: LabelItem[] = []
      for (const { b, e, p, sx, sy, off, left } of shown) {
        e.obj.center.set(left ? 1 : 0, 0.5)
        items.push({
          id: b.id,
          x: left ? sx - off - e.size.w : sx + off,
          y: sy - e.size.h / 2,
          depth: stage.camera.position.distanceTo(p),
          w: e.size.w,
          h: e.size.h,
          isMoon: b.level >= 2 && !isSunBody(b),
          isFocus: b.id === o.selected || b.id === o.hovered,
        })
      }
      const visible = layoutLabels(items, o.zoomNear)
      for (const [id, e] of entries) e.obj.visible = visible.has(id)
    },
    element: (id) => entries.get(id)?.el,
    remove,
    dispose() {
      for (const id of [...entries.keys()]) remove(id)
    },
  }
}
