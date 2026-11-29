// Orbit trails: an arc behind the body, in its parent's frame. It grows with run time
// and fades to its tail. Brightness stays below the bloom threshold.
import * as THREE from 'three'
import { orbitPosition } from '../../../plugin/sim/kepler'
import { displayRadius } from '../../../plugin/sim/mass'
import { trailArcDeg, type Body, type World } from '../../../plugin/sim/system'
import { R } from './constants'
import { labelOpacity } from './status'

export type TrailView = {
  object: THREE.Line
  /** head: the drawn position of the body. nowMs: the page clock. */
  update(b: Body, head: THREE.Vector3, nowMs: number): void
  dispose(): void
}

export function createTrail(body: Body): TrailView {
  const n = R.TRAIL_SEGMENTS + 1
  const geo = new THREE.BufferGeometry()
  const positions = new Float32Array(n * 3)
  const colors = new Float32Array(n * 3)
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const mat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  })
  const object = new THREE.Line(geo, mat)
  object.name = `trail ${body.id}`
  object.frustumCulled = false
  object.renderOrder = 9
  object.visible = false

  const o0 = new THREE.Vector3()
  return {
    object,
    update(b, head, nowMs) {
      const live = (b.phase === 'forming' || b.phase === 'orbit' || b.phase === 'fade') && b.spiral === null && b.a.x > 1e-6
      const full = displayRadius(b.row.tokens, b.level)
      const gain = R.TRAIL_GAIN * labelOpacity(b) * (full > 0 ? Math.min(1, Math.max(0, b.r.x / full)) : 0)
      object.visible = live && gain > 0.01
      if (!object.visible) return
      const arc = (trailArcDeg(nowMs - b.row.start) * Math.PI) / 180
      const { e, inc, node, argPeri } = b.el
      const here = orbitPosition(b.a.x, e, inc, node, argPeri, b.L)
      o0.set(here[0], here[1], here[2])
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1)
        const q = orbitPosition(b.a.x, e, inc, node, argPeri, b.L - arc * u)
        positions[i * 3] = head.x + q[0] - o0.x
        positions[i * 3 + 1] = head.y + q[1] - o0.y
        positions[i * 3 + 2] = head.z + q[2] - o0.z
        const f = (1 - u) * (1 - u) * gain
        colors[i * 3] = R.TRAIL_COLOR[0] * f
        colors[i * 3 + 1] = R.TRAIL_COLOR[1] * f
        colors[i * 3 + 2] = R.TRAIL_COLOR[2] * f
      }
      geo.attributes.position!.needsUpdate = true
      geo.attributes.color!.needsUpdate = true
    },
    dispose() {
      object.removeFromParent()
      geo.dispose()
      mat.dispose()
    },
  }
}

export type TrailsView = {
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>, nowMs: number): void
  dispose(): void
}

/** One trail for each planet and moon that is not gone. The sun has none. */
export function createTrails(scene: THREE.Scene): TrailsView {
  const views = new Map<string, TrailView>()
  return {
    sync(w, pos, nowMs) {
      for (const [id, v] of views) {
        const b = w.bodies.get(id)
        if (!b || b.phase === 'gone') {
          v.dispose()
          views.delete(id)
        }
      }
      for (const b of w.bodies.values()) {
        if (b.row.parentId === null || b.phase === 'gone') continue
        const p = pos.get(b.id)
        if (!p) continue
        let v = views.get(b.id)
        if (!v) {
          v = createTrail(b)
          scene.add(v.object)
          views.set(b.id, v)
        }
        v.update(b, p, nowMs)
      }
    },
    dispose() {
      for (const v of views.values()) v.dispose()
      views.clear()
    },
  }
}
