// Status looks and burst effects.
import * as THREE from 'three'
import type { Status } from '../../../plugin/contract/snapshot'
import { C } from '../../../plugin/sim/constants'
import { displayRadius } from '../../../plugin/sim/mass'
import type { Body, World } from '../../../plugin/sim/system'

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

/**
 * The strength of the soft glow around a forming body, 0 to 1. It starts at 1 and fades out
 * over the forming time. A row that is still forming keeps a soft glow until it runs.
 */
export function formingGlow(b: { phase: Body['phase']; phaseT: number; row: Pick<Body['row'], 'status'> }): number {
  if (b.phase !== 'forming') return 0
  const u = Math.min(1, Math.max(0, b.phaseT / C.FORM_S))
  const fade = 1 - u * u * (3 - 2 * u)
  return b.row.status === 'forming' ? Math.max(fade, FORMING_HOLD) : fade
}

const FORMING_HOLD = 0.45
/** The glow color. Normal blending with a color under 1 keeps the pixel under the bloom threshold. */
const GLOW_COLOR: [number, number, number] = [0.95, 0.9, 0.78]
const GLOW_OPACITY = 0.7
/** The glow sprite size, in body radii. A body that has almost no radius yet uses part of its target radius. */
const GLOW_SCALE = 4.5
const GLOW_MIN_R = 0.35
/** The smallest glow size on screen, in CSS pixels, so a small new body still shows its glow. */
const GLOW_MIN_PX = 40

/** A small radial falloff texture for the glow: 1 at the center, 0 at the edge. */
function glowTexture(): THREE.DataTexture {
  const n = 64
  const data = new Uint8Array(n * n * 4)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const dx = (x + 0.5) / n - 0.5
      const dy = (y + 0.5) / n - 0.5
      const r = Math.min(1, Math.hypot(dx, dy) * 2)
      const a = (1 - r) * (1 - r)
      const i = (y * n + x) * 4
      data[i] = data[i + 1] = data[i + 2] = 255
      data[i + 3] = Math.round(a * 255)
    }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat)
  tex.needsUpdate = true
  return tex
}

export const MAX_BURSTS_PER_S = 3

/**
 * A gate that lets at most 3 flashes through in any one second. Times are in ms.
 * `reserve` keeps that many slots free: lightning asks with reserve 1, so a done or
 * failed burst always has one slot in the window.
 */
export function createBurstGate(max = MAX_BURSTS_PER_S): { allow(tMs: number, reserve?: number): boolean } {
  const times: number[] = []
  return {
    allow(tMs, reserve = 0) {
      while (times.length > 0 && tMs - times[0]! >= 1000) times.shift()
      if (times.length >= max - reserve) return false
      times.push(tMs)
      return true
    },
  }
}

export type BurstKind = 'done' | 'failed' | 'stopped'

// done: a small white flash. failed: a red burst. stopped: a grey fade.
// Only done and failed pass the bloom threshold, and only for a short time. They add light.
// stopped uses normal blending with a color under 1: it mixes the pixel toward grey and
// never makes a pixel brighter than the pixel or the grey, so it never passes the threshold.
type BurstSpec = {
  color: [number, number, number]
  blending: THREE.Blending
  life: number
  grow: number
  start: number
}
const KINDS: Record<BurstKind, BurstSpec> = {
  done: { color: [1.7, 1.7, 1.7], blending: THREE.AdditiveBlending, life: 0.6, grow: 2.2, start: 0.6 },
  failed: { color: [1.9, 0.18, 0.1], blending: THREE.AdditiveBlending, life: 1.2, grow: 3.2, start: 0.8 },
  stopped: { color: [0.45, 0.47, 0.5], blending: THREE.NormalBlending, life: 1.5, grow: 1.6, start: 1.0 },
}

type Live = { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; kind: BurstKind; t0: number; r: number }

export type StatusFx = {
  /** Start a burst at p. Returns false when the rate gate or reduced motion stops it. */
  burst(kind: BurstKind, p: THREE.Vector3, r: number, tMs: number): boolean
  /**
   * Watch the world for ends, move the live bursts, and draw the glow of forming bodies.
   * pxPerUnit gives CSS pixels for one world unit at a point; with it, a glow has a minimum size on screen.
   */
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>, tMs: number, pxPerUnit?: (p: THREE.Vector3) => number): void
  dispose(): void
}

/** What planets and the status effects share: the reduced-motion switch and one scene-wide flash gate. */
export type FlashPolicy = { flashes: boolean; gate: { allow(tMs: number, reserve?: number): boolean } }

export function createStatusFx(scene: THREE.Scene, policy: FlashPolicy): StatusFx {
  const { flashes, gate } = policy
  const geo = new THREE.SphereGeometry(1, 24, 16)
  const live: Live[] = []
  const last = new Map<string, Body['phase']>()
  let glowTex: THREE.DataTexture | null = null
  const glows = new Map<string, { sprite: THREE.Sprite; mat: THREE.SpriteMaterial; k: number; tMs: number }>()
  const dropGlow = (id: string): void => {
    const g = glows.get(id)
    if (!g) return
    g.sprite.removeFromParent()
    g.mat.dispose()
    glows.delete(id)
  }

  /** The soft glow of forming bodies. It eases, so a change of phase never jumps. The sun has its own corona. */
  const syncGlows = (
    w: World,
    pos: ReadonlyMap<string, THREE.Vector3>,
    tMs: number,
    pxPerUnit?: (p: THREE.Vector3) => number,
  ): void => {
    for (const id of [...glows.keys()]) if (!w.bodies.has(id)) dropGlow(id)
    for (const b of w.bodies.values()) {
      const p = pos.get(b.id)
      const target = b.row.parentId === null || !p ? 0 : formingGlow(b)
      let g = glows.get(b.id)
      if (!g) {
        if (target <= 0 || !p) continue
        glowTex ??= glowTexture()
        const mat = new THREE.SpriteMaterial({
          map: glowTex,
          color: new THREE.Color().setRGB(...GLOW_COLOR, THREE.LinearSRGBColorSpace),
          transparent: true,
          depthWrite: false,
          blending: THREE.NormalBlending,
          toneMapped: false,
        })
        const sprite = new THREE.Sprite(mat)
        sprite.renderOrder = 11
        scene.add(sprite)
        g = { sprite, mat, k: target, tMs }
        glows.set(b.id, g)
      }
      const dt = Math.min(Math.max(tMs - g.tMs, 0), 250) / 1000
      g.tMs = tMs
      g.k += (target - g.k) * (1 - Math.exp(-6 * dt))
      if (target <= 0 && g.k < 0.01) {
        dropGlow(b.id)
        continue
      }
      if (p) g.sprite.position.copy(p)
      const r = Math.max(b.r.x, GLOW_MIN_R * displayRadius(b.row.tokens, b.level))
      const k = p && pxPerUnit ? pxPerUnit(p) : 0
      g.sprite.scale.setScalar(Math.max(GLOW_SCALE * r, k > 0 && Number.isFinite(k) ? GLOW_MIN_PX / k : 0))
      g.mat.opacity = GLOW_OPACITY * g.k
    }
  }

  const burst = (kind: BurstKind, p: THREE.Vector3, r: number, tMs: number): boolean => {
    // The grey stopped fade uses normal blending under 1, so it never blooms and does not use the flash gate.
    if (!flashes || !(r > 0) || (kind !== 'stopped' && !gate.allow(tMs))) return false
    const spec = KINDS[kind]
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(...spec.color, THREE.LinearSRGBColorSpace),
      transparent: true,
      depthWrite: false,
      blending: spec.blending,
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
    sync(w, pos, tMs, pxPerUnit) {
      syncGlows(w, pos, tMs, pxPerUnit)
      for (const b of w.bodies.values()) {
        const before = last.get(b.id)
        last.set(b.id, b.phase)
        if (before === undefined || before === b.phase) continue
        if (b.phase === 'gone' && before === 'spiral' && b.row.status === 'done') {
          const p = (b.parentId && pos.get(b.parentId)) || pos.get(b.id)
          const parent = b.parentId ? w.bodies.get(b.parentId) : undefined
          if (p) burst('done', p, Math.max(0.5 * (parent?.r.x ?? 0), 0.5 * b.r.x), tMs)
        } else if (b.phase === 'fade' && (b.row.status === 'failed' || b.row.status === 'stopped')) {
          // A fade with a row that did not end (a missing sun row, for example) gets no burst.
          const p = pos.get(b.id)
          if (p) burst(b.row.status, p, Math.max(b.r.x, 1e-3), tMs)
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
      for (const id of [...glows.keys()]) dropGlow(id)
      glowTex?.dispose()
      geo.dispose()
    },
  }
}
