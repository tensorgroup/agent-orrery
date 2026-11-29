// Gauge rings: a flat arc around each body, always facing the camera.
// The arc shows context fill, from the top and clockwise. Ticks show effort.
// The ring has a minimum size on screen, so a tiny body still has a readable gauge.
import * as THREE from 'three'
import { displayRadius } from '../../../plugin/sim/mass'
import type { Body, World } from '../../../plugin/sim/system'
import { R } from './constants'
import { fadeScale, labelOpacity } from './status'
import { effortLevel } from './presets'

export type GaugeGeometry = { arcEnd: number; thick: boolean; ticks: number; dashed: boolean }

const TAU = Math.PI * 2

/** The numbers that draw one ring. A null fill (window not known) gives a dashed ring. */
export function gaugeGeometry(fill: number | null, effort: 0 | 1 | 2 | 3 | 4 | 5): GaugeGeometry {
  if (fill === null || !Number.isFinite(fill)) return { arcEnd: 0, thick: false, ticks: effort, dashed: true }
  const f = Math.min(1, Math.max(0, fill))
  return { arcEnd: f * TAU, thick: f >= 0.8, ticks: effort, dashed: false }
}

/** The ring radius on screen, in CSS pixels. It never falls under R.GAUGE_MIN_PX. */
export function gaugeRadiusPx(ringWorldRadius: number, pxPerUnit: number): number {
  const px = ringWorldRadius * pxPerUnit
  return Number.isFinite(px) ? Math.max(px, R.GAUGE_MIN_PX) : R.GAUGE_MIN_PX
}

const vert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  }
`

// Lengths are in CSS pixels. Colors stay below 1.2, so the ring never blooms.
const frag = /* glsl */ `
  #define TAU 6.2831853
  #define PI 3.1415927
  uniform float uHalfPx;
  uniform float uRingPx;
  uniform float uArc;
  uniform float uTicks;
  uniform float uThick;
  uniform float uDashed;
  uniform float uOpacity;
  uniform float uTime;
  uniform vec3 uCool;
  uniform vec3 uHot;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * uHalfPx;
    float d = length(p);
    // Only the ring band and the ticks draw. Discard the rest first, so atan never sees (0, 0).
    if (d < max(uRingPx - 5.0, 1.0) || d > uRingPx + 10.0) discard;
    // The angle from the top, clockwise.
    float ang = atan(p.x, p.y);
    if (ang < 0.0) ang += TAU;
    float pulse = 1.0 + 0.18 * uThick * sin(uTime * 2.2);
    float w = mix(2.0, 4.5, uThick) * pulse;
    float band = 1.0 - smoothstep(0.5 * w - 0.5, 0.5 * w + 0.5, abs(d - uRingPx));
    float dash = mix(1.0, step(0.5, fract(ang / TAU * 28.0)), uDashed);
    float track = band * mix(0.38, 0.6, uDashed) * dash;
    float fillA = band * step(ang, uArc) * step(0.001, uArc);
    float tickA = 0.0;
    float n = max(uTicks, 1.0);
    for (int i = 0; i < 5; i++) {
      if (float(i) < uTicks) {
        float ta = (float(i) + 0.5) * TAU / n;
        float da = abs(mod(ang - ta + PI, TAU) - PI);
        float across = d * da;
        float along = d - (uRingPx + 3.0);
        float t = (1.0 - smoothstep(1.0, 1.8, across)) * step(0.0, along) * (1.0 - smoothstep(5.0, 6.0, along));
        tickA = max(tickA, t);
      }
    }
    vec3 cool = mix(uCool, uHot, uThick);
    float a = max(max(track, fillA), tickA);
    vec3 col = tickA >= max(track, fillA) ? vec3(0.92, 0.95, 1.0) : (fillA >= track ? cool : uCool * 0.6);
    gl_FragColor = vec4(col, a * uOpacity);
    if (gl_FragColor.a < 0.004) discard;
  }
`

export type GaugeUpdate = {
  fill: number | null
  effort: 0 | 1 | 2 | 3 | 4 | 5
  /** The ring radius and the plane half-size, in CSS pixels. */
  ringPx: number
  /** CSS pixels for one world unit at the body. Must be above 0. */
  pxPerUnit: number
  opacity: number
  /** Seconds. */
  t: number
}

export type GaugeView = {
  object: THREE.Mesh
  /** Place it at p and face the camera. */
  update(p: THREE.Vector3, camera: THREE.Camera, u: GaugeUpdate): void
  dispose(): void
}

let quad: THREE.PlaneGeometry | null = null

export function createGauge(): GaugeView {
  quad ??= new THREE.PlaneGeometry(2, 2)
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uHalfPx: { value: 1 },
      uRingPx: { value: 1 },
      uArc: { value: 0 },
      uTicks: { value: 0 },
      uThick: { value: 0 },
      uDashed: { value: 0 },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
      uCool: { value: new THREE.Color(...R.GAUGE_COLOR) },
      uHot: { value: new THREE.Color(...R.GAUGE_HOT) },
    },
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  })
  const object = new THREE.Mesh(quad, mat)
  object.renderOrder = 10
  object.frustumCulled = false
  object.visible = false
  return {
    object,
    update(p, camera, u) {
      const g = gaugeGeometry(u.fill, u.effort)
      const half = u.ringPx + R.GAUGE_PAD_PX
      const world = half / Math.max(u.pxPerUnit, 1e-9)
      object.position.copy(p)
      object.quaternion.copy(camera.quaternion)
      object.scale.setScalar(world)
      const m = mat.uniforms
      m.uHalfPx!.value = half
      m.uRingPx!.value = u.ringPx
      m.uArc!.value = g.arcEnd
      m.uTicks!.value = g.ticks
      m.uThick!.value = g.thick ? 1 : 0
      m.uDashed!.value = g.dashed ? 1 : 0
      m.uOpacity!.value = Math.min(1, Math.max(0, u.opacity))
      m.uTime!.value = u.t
      object.visible = u.opacity > 0.01
    },
    dispose() {
      object.removeFromParent()
      mat.dispose()
    },
  }
}

/** The parts of the stage that the gauges read. */
export type GaugeStage = {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  renderer: THREE.WebGLRenderer
}

/** CSS pixels for one world unit at point p. */
export function cssPxPerUnit(stage: Pick<GaugeStage, 'camera' | 'renderer'>, p: THREE.Vector3): number {
  const el = stage.renderer.domElement
  const h = el.clientHeight || el.height / (stage.renderer.getPixelRatio() || 1)
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(stage.camera.fov / 2))
  const dist = Math.max(stage.camera.position.distanceTo(p), 1e-6)
  return h / 2 / (dist * tanHalf)
}

/** The fraction of its full radius that a body has now. It grows when forming and shrinks when ending. */
function presence(b: Body): number {
  const full = displayRadius(b.row.tokens, b.level)
  return full > 0 ? Math.min(1, Math.max(0, b.r.x / full)) : 0
}

export const fillOf = (b: Body): number | null =>
  b.row.tokens === null || b.row.window === null || b.row.window <= 0 ? null : b.row.tokens / b.row.window

/** What the frame knows about the view. Moon rings fade unless the view is near, or the moon is picked. */
export type GaugeFocus = { zoomNear: boolean; selected: string | null; hovered: string | null }

export type GaugesView = {
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>, view: GaugeFocus): void
  /** The ring radius on screen of a body, in CSS pixels. Labels use it. */
  ringPx(id: string): number | undefined
  dispose(): void
}

/** One gauge ring for each body that is not gone. */
export function createGauges(stage: GaugeStage): GaugesView {
  const views = new Map<string, GaugeView>()
  const rings = new Map<string, number>()
  return {
    sync(w, pos, view) {
      for (const [id, v] of views) {
        const b = w.bodies.get(id)
        if (!b || b.phase === 'gone') {
          v.dispose()
          views.delete(id)
          rings.delete(id)
        }
      }
      for (const b of w.bodies.values()) {
        if (b.phase === 'gone') continue
        const p = pos.get(b.id)
        if (!p || !(b.r.x > 1e-4)) {
          views.get(b.id)?.dispose()
          views.delete(b.id)
          rings.delete(b.id)
          continue
        }
        let v = views.get(b.id)
        if (!v) {
          v = createGauge()
          v.object.userData.bodyId = b.id
          stage.scene.add(v.object)
          views.set(b.id, v)
        }
        const moonFar = b.level >= 2 && !view.zoomNear && b.id !== view.selected && b.id !== view.hovered
        const k = cssPxPerUnit(stage, p)
        const ringPx = gaugeRadiusPx(R.GAUGE_SCALE * b.r.x * fadeScale(b), k)
        rings.set(b.id, ringPx)
        v.update(p, stage.camera, {
          fill: fillOf(b),
          effort: effortLevel(b.row.effort),
          ringPx,
          pxPerUnit: k,
          opacity: presence(b) * labelOpacity(b) * (moonFar ? R.GAUGE_MOON_FAR_OPACITY : 1),
          t: w.t,
        })
      }
    },
    ringPx: (id) => rings.get(id),
    dispose() {
      for (const v of views.values()) v.dispose()
      views.clear()
      rings.clear()
    },
  }
}
