// Status looks and burst effects.
import * as THREE from 'three'
import type { Status } from '../../../contract/snapshot'
import { C } from '../sim/constants'
import type { Body, World } from '../sim/system'

export type StatusLook = { dim: number; cloudSpeed: number }

const QUIET: StatusLook = { dim: 0, cloudSpeed: 1 }
const WAITING: StatusLook = { dim: 0.35, cloudSpeed: 0.3 }

/** Waiting and idle dim the body a little and slow its clouds. waiting-children stays normal. */
export function statusLook(status: Status): StatusLook {
  return status === 'waiting' || status === 'idle' ? WAITING : QUIET
}

/** The size of a body that ends in a failed or stopped fade. It goes from 1 to 0. */
export function fadeScale(b: Pick<Body, 'phase' | 'phaseT'>): number {
  if (b.phase !== 'fade') return 1
  const u = Math.min(1, Math.max(0, b.phaseT / C.FADE_S))
  return 1 - u * u * (3 - 2 * u)
}

/** The label opacity. A label fades with its body in the done spiral and in the failed or stopped fade. */
export function labelOpacity(b: Pick<Body, 'phase' | 'phaseT'>): number {
  if (b.phase === 'gone') return 0
  const len = b.phase === 'spiral' ? C.DONE_SPIRAL_S : b.phase === 'fade' ? C.FADE_S : 0
  if (len === 0) return 1
  return 1 - Math.min(1, Math.max(0, b.phaseT / len))
}

export const MAX_BURSTS_PER_S = 3

/** A gate that lets at most 3 bursts through in any one second. Times are in ms. */
export function createBurstGate(max = MAX_BURSTS_PER_S): { allow(tMs: number): boolean } {
  const times: number[] = []
  return {
    allow(tMs) {
      while (times.length > 0 && tMs - times[0]! >= 1000) times.shift()
      if (times.length >= max) return false
      times.push(tMs)
      return true
    },
  }
}

export type BurstKind = 'done' | 'failed' | 'stopped'

// done: a small white flash. failed: a red burst. stopped: a grey fade.
// Only done and failed pass the bloom threshold, and only for a short time.
const KINDS: Record<BurstKind, { color: [number, number, number]; life: number; grow: number; start: number }> = {
  done: { color: [1.7, 1.7, 1.7], life: 0.6, grow: 2.2, start: 0.6 },
  failed: { color: [1.9, 0.18, 0.1], life: 1.2, grow: 3.2, start: 0.8 },
  stopped: { color: [0.45, 0.47, 0.5], life: 1.5, grow: 1.6, start: 1.0 },
}

type Live = { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; kind: BurstKind; t0: number; r: number }

export type StatusFx = {
  /** Start a burst at p. Returns false when the rate gate or reduced motion stops it. */
  burst(kind: BurstKind, p: THREE.Vector3, r: number, tMs: number): boolean
  /** Watch the world for ends, and move the live bursts. */
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>, tMs: number): void
  dispose(): void
}

/** What planets and the status effects share: the reduced-motion switch and one scene-wide flash gate. */
export type FlashPolicy = { flashes: boolean; gate: { allow(tMs: number): boolean } }

export function createStatusFx(scene: THREE.Scene, policy: FlashPolicy): StatusFx {
  const { flashes, gate } = policy
  const geo = new THREE.SphereGeometry(1, 24, 16)
  const live: Live[] = []
  const last = new Map<string, Body['phase']>()

  const burst = (kind: BurstKind, p: THREE.Vector3, r: number, tMs: number): boolean => {
    if (!flashes || !(r > 0) || !gate.allow(tMs)) return false
    const spec = KINDS[kind]
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(...spec.color, THREE.LinearSRGBColorSpace),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.copy(p)
    mesh.renderOrder = 12
    scene.add(mesh)
    live.push({ mesh, mat, kind, t0: tMs, r })
    return true
  }

  return {
    burst,
    sync(w, pos, tMs) {
      for (const b of w.bodies.values()) {
        const before = last.get(b.id)
        last.set(b.id, b.phase)
        if (before === undefined || before === b.phase) continue
        if (b.phase === 'gone' && before === 'spiral' && b.row.status === 'done') {
          const p = (b.parentId && pos.get(b.parentId)) || pos.get(b.id)
          const parent = b.parentId ? w.bodies.get(b.parentId) : undefined
          if (p) burst('done', p, Math.max(0.5 * (parent?.r.x ?? 0), 0.5 * b.r.x), tMs)
        } else if (b.phase === 'fade') {
          const p = pos.get(b.id)
          if (p) burst(b.row.status === 'stopped' ? 'stopped' : 'failed', p, Math.max(b.r.x, 1e-3), tMs)
        }
      }
      for (const id of last.keys()) if (!w.bodies.has(id)) last.delete(id)
      for (let i = live.length - 1; i >= 0; i--) {
        const f = live[i]!
        const spec = KINDS[f.kind]
        const u = (tMs - f.t0) / 1000 / spec.life
        if (u >= 1 || u < 0) {
          f.mesh.removeFromParent()
          f.mat.dispose()
          live.splice(i, 1)
          continue
        }
        f.mesh.scale.setScalar(f.r * (spec.start + (spec.grow - spec.start) * Math.sqrt(u)))
        f.mat.opacity = (1 - u) * (1 - u) * 0.85
      }
    },
    dispose() {
      for (const f of live) {
        f.mesh.removeFromParent()
        f.mat.dispose()
      }
      live.length = 0
      geo.dispose()
    },
  }
}
