// The terminal picture of the orrery. It is a pure function of the world and the time.
// The renderer draws on a canvas of square samples, S by 2S for each cell, then box-filters
// the samples down to the pixels of a cell. In 'quadrant' mode a cell holds 2 by 2 pixels and
// shows them with a quadrant block; in 'half' mode it holds 1 by 2 pixels and uses '▀' or '▄'.
// A cell shows two colors only, so the encoder picks the best split of its pixels into two.
// The pane repaints the cells with $.ui.blit.
import { C } from '../sim/constants'
import { drawText, FONT_H, textWidth } from './font'
import { toBase64 } from './png'
import { hash01, mulberry32 } from '../sim/hash'
import { orbitPosition } from '../sim/kepler'
import { effortLevel, familyOf, type Family } from '../sim/model'
import { trailArcDeg, type Body, type Tree, type World } from '../sim/system'

type Rgb = [number, number, number]

/** The default color of the terminal, bit 24 alone. */
export const DEFAULT = 0x01000000
const SPACE = 0x20

/** How many pixels one cell holds. Raster takes BMP characters only, so sextants are not possible. */
export type PixelMode = 'quadrant' | 'half'

/** Raster square samples across one cell; a cell is S by 2S samples. Even, so a quadrant pixel is S/2 by S. */
const RASTER_S = 4

/**
 * The sample grid of one render. S: samples across a cell (a cell is S by 2S).
 * line: the side of a thin-feature block. gain: extra light for thin features that a box filter spreads.
 */
type Grid = { S: number; line: number; gain: number }

/**
 * The block for each set of foreground pixels. Quadrant bits: 1 top left, 2 top right,
 * 4 bottom left, 8 bottom right. Half bits: 1 top, 2 bottom.
 */
const QUADRANT_GLYPH = [SPACE, 0x2598, 0x259d, 0x2580, 0x2596, 0x258c, 0x259e, 0x259b, 0x2597, 0x259a, 0x2590, 0x259c, 0x2584, 0x2599, 0x259f, SPACE]
const HALF_GLYPH = [SPACE, 0x2580, 0x2584, SPACE]

/** Surface colors per family, sRGB 0..1: dark, mid, light. */
const SURFACE: Record<Family, [Rgb, Rgb, Rgb]> = {
  haiku: [[0.36, 0.58, 0.78], [0.72, 0.86, 0.96], [0.95, 0.98, 1]],
  sonnet: [[0.04, 0.16, 0.48], [0.13, 0.42, 0.85], [0.3, 0.62, 0.3]],
  opus: [[0.62, 0.3, 0.14], [0.93, 0.62, 0.3], [0.99, 0.88, 0.66]],
  fable: [[0.36, 0.12, 0.62], [0.68, 0.38, 0.98], [0.94, 0.8, 1]],
  other: [[0.42, 0.18, 0.1], [0.72, 0.36, 0.2], [0.86, 0.6, 0.42]],
}

/** The color of a family in labels, orbits and trails. */
export const ACCENT: Record<Family, Rgb> = {
  haiku: [0.6, 0.85, 1],
  sonnet: [0.35, 0.62, 1],
  opus: [1, 0.68, 0.32],
  fable: [0.8, 0.55, 1],
  other: [0.92, 0.5, 0.36],
}

const SPACE_BG: Rgb = [0.012, 0.016, 0.045]
const FAILED: Rgb = [1, 0.2, 0.15]

/** What the renderer keeps between frames: the eased zoom and the star field. */
export type SceneState = {
  scale: number | null
  /** The sample buffer of the last frame, used again while the size stays the same. */
  samples: Float32Array | null
  stars: { w: number; h: number; list: Array<{ x: number; y: number; b: number; ph: number; c: Rgb }> } | null
}

export function createSceneState(): SceneState {
  return { scale: null, samples: null, stars: null }
}

export type Frame = { columns: number; rows: number; words: Uint32Array }

/** Pack an sRGB color into 0x00RRGGBB with 4 bits for each channel, so few color pairs appear. */
export function pack(c: Rgb): number {
  return pack3(c[0], c[1], c[2])
}

const q4 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 15) * 17
/** pack() for three numbers, with no array. */
function pack3(r: number, g: number, b: number): number {
  return (q4(r) << 16) | (q4(g) << 8) | q4(b)
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const scaleRgb = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k]
const grey = (a: Rgb): Rgb => {
  const l = 0.3 * a[0] + 0.55 * a[1] + 0.15 * a[2]
  return [l, l, l]
}

/** Smooth value noise in 3D, 0..1. */
function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const zi = Math.floor(z)
  const f = (t: number) => t * t * (3 - 2 * t)
  const u = f(x - xi)
  const v = f(y - yi)
  const w = f(z - zi)
  const h = (i: number, j: number, k: number) => {
    let n = (i * 374761393 + j * 668265263 + k * 1274126177) | 0
    n = Math.imul(n ^ (n >>> 13), 1274126177)
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296
  }
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  return lerp(
    lerp(lerp(h(xi, yi, zi), h(xi + 1, yi, zi), u), lerp(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
    lerp(lerp(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), lerp(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v),
    w,
  )
}

const fbm = (x: number, y: number, z: number) => 0.6 * noise3(x, y, z) + 0.3 * noise3(x * 2.1, y * 2.1, z * 2.1) + 0.1 * noise3(x * 4.3, y * 4.3, z * 4.3)

/** The pixel canvas: linear RGB floats, w by h. */
class Canvas {
  readonly px: Float32Array
  /** buf is used when it has the right length; fill() then writes every sample. */
  constructor(readonly w: number, readonly h: number, buf: Float32Array | null = null) {
    this.px = buf !== null && buf.length === w * h * 3 ? buf : new Float32Array(w * h * 3)
  }
  fill(c: Rgb) {
    for (let i = 0; i < this.w * this.h; i++) {
      this.px[i * 3] = c[0]
      this.px[i * 3 + 1] = c[1]
      this.px[i * 3 + 2] = c[2]
    }
  }
  /** Blend c over the pixel with coverage a. */
  blend(x: number, y: number, c: Rgb, a: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return
    const i = (y * this.w + x) * 3
    const k = Math.min(1, a)
    this.px[i] = this.px[i]! + (c[0] - this.px[i]!) * k
    this.px[i + 1] = this.px[i + 1]! + (c[1] - this.px[i + 1]!) * k
    this.px[i + 2] = this.px[i + 2]! + (c[2] - this.px[i + 2]!) * k
  }
  /** Add light to the pixel. */
  add(x: number, y: number, c: Rgb, k: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || k <= 0) return
    const i = (y * this.w + x) * 3
    this.px[i] = this.px[i]! + c[0] * k
    this.px[i + 1] = this.px[i + 1]! + c[1] * k
    this.px[i + 2] = this.px[i + 2]! + c[2] * k
  }
  /** Add light to a block of samples: w by h from (x, y), with x and y floored. */
  addBlock(x: number, y: number, w: number, h: number, c: Rgb, k: number) {
    const x0 = Math.floor(x)
    const y0 = Math.floor(y)
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.add(x0 + i, y0 + j, c, k)
  }
  /** Blend c over a block of samples. */
  blendBlock(x: number, y: number, w: number, h: number, c: Rgb, a: number) {
    const x0 = Math.floor(x)
    const y0 = Math.floor(y)
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.blend(x0 + i, y0 + j, c, a)
  }
  get(x: number, y: number): Rgb {
    const i = (y * this.w + x) * 3
    return [this.px[i]!, this.px[i + 1]!, this.px[i + 2]!]
  }
  /** A soft dot with radius r around (cx, cy), added as light. */
  glow(cx: number, cy: number, r: number, c: Rgb, k: number) {
    if (r <= 0 || k <= 0) return
    // Only the part on the canvas, and only inside the circle: a sun's corona can be wider than the pane.
    const x0 = Math.max(0, Math.floor(cx - r))
    const x1 = Math.min(this.w - 1, Math.ceil(cx + r))
    const y0 = Math.max(0, Math.floor(cy - r))
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r))
    const r2 = r * r
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx
        const q = dx * dx + dy * dy
        if (q >= r2) continue
        const u = 1 - Math.sqrt(q) / r
        const i = (y * this.w + x) * 3
        const f = k * u * u
        this.px[i] = this.px[i]! + c[0] * f
        this.px[i + 1] = this.px[i + 1]! + c[1] * f
        this.px[i + 2] = this.px[i + 2]! + c[2] * f
      }
    }
  }
}

/** The view: the camera looks down at the orbit plane at an angle. */
type View = { cx: number; cy: number; s: number; sinEl: number; cosEl: number }

/** World to screen pixels. Depth grows toward the viewer. */
function project(v: View, p: readonly number[]): [number, number, number] {
  const [x, y, z] = p as [number, number, number]
  return [v.cx + x * v.s, v.cy + (z * v.sinEl - y * v.cosEl) * v.s, z * v.cosEl + y * v.sinEl]
}

/** A world direction in view space: x right, y down, z toward the viewer. */
function toView(v: View, d: readonly number[]): Rgb {
  const [x, y, z] = d as [number, number, number]
  return [x, z * v.sinEl - y * v.cosEl, z * v.cosEl + y * v.sinEl]
}

/** Moons and deeper orbits spread out more on screen than in the world, so they stay apart from their planet. */
const LEVEL_GAIN = [1, 1, 2.6, 2.6]
const gainAt = (level: number) => LEVEL_GAIN[Math.min(level, LEVEL_GAIN.length - 1)]!
/** Planet orbits: distance d on screen is REF * (d / REF) ** POW, so inner orbits clear the sun. */
const SPREAD_REF = 12
const SPREAD_POW = 0.55

/** A body's offset from its parent as the screen shows it, in world units. */
function spread(level: number, p: readonly number[]): [number, number, number] {
  const [x, y, z] = p as [number, number, number]
  if (level >= 2) {
    const g = gainAt(level)
    return [x * g, y * g, z * g]
  }
  const h = Math.hypot(x, y, z)
  if (h < 1e-6) return [x, y, z]
  const k = (SPREAD_REF * Math.pow(h / SPREAD_REF, SPREAD_POW)) / h
  return [x * k, y * k, z * k]
}

/** The screen distance of an orbit radius a at a level, in world units. */
const spreadRadius = (level: number, a: number) => (level >= 2 ? a * gainAt(level) : SPREAD_REF * Math.pow(Math.max(0, a) / SPREAD_REF, SPREAD_POW))

/** Body radius on screen: bigger than the world radius, so a small pane still shows a disc. */
function pixelRadius(b: Body, s: number, H: number, S: number): number {
  // The sizes are in half-cell units, S samples each.
  const min = (b.level === 0 ? 3 : b.level === 1 ? 2 : 1.1) * S
  // In a short pane the sun must leave room for the orbits around it.
  const max = b.level === 0 ? Math.max(3 * S, Math.min(9 * S, H * 0.16)) : (b.level === 1 ? 5.5 : 2.6) * S
  const gain = b.level === 0 ? 1.2 : 2.4
  const r = b.r.x * s * gain
  if (r <= 0.05 * S) return 0
  return Math.min(max, Math.max(min * Math.min(1, b.r.x / 0.3), r))
}

/** The screen positions of all bodies, with the per-level spread. Returns pixel x, y and depth. */
function screenPositions(w: World, tree: Tree, v: View): Map<string, [number, number, number]> {
  const out = new Map<string, [number, number, number]>()
  const walk = (b: Body, parent: [number, number, number] | null) => {
    let p: [number, number, number]
    if (parent === null) p = project(v, b.world)
    else {
      const d = toView(v, spread(b.level, b.local))
      p = [parent[0] + d[0] * v.s, parent[1] + d[1] * v.s, parent[2] + d[2]]
    }
    out.set(b.id, p)
    for (const c of tree.kids.get(b.id) ?? []) walk(c, p)
  }
  for (const r of tree.roots) walk(r, null)
  void w
  return out
}

/** The radius that the system needs on screen, in world units, for the zoom. */
function systemRadius(tree: Tree): number {
  let r = 4
  const sun = tree.roots.find((b) => b.row.parentId === null)
  const planets = sun ? (tree.kids.get(sun.id) ?? []) : tree.roots
  for (const p of planets) {
    if (p.phase === 'gone') continue
    let reach = 0
    for (const m of tree.kids.get(p.id) ?? []) if (m.phase !== 'gone') reach = Math.max(reach, spreadRadius(m.level, m.a.x) * 1.05 + 0.8)
    r = Math.max(r, spreadRadius(p.level, p.a.x * (1 + p.el.e)) + reach + 1)
  }
  return r
}

/** The stars, on the pixel grid (w by h pixels). n is how many: the caller asks one per 55 cells. */
function stars(state: SceneState, w: number, h: number, n: number) {
  if (state.stars && state.stars.w === w && state.stars.h === h) return state.stars.list
  const rnd = mulberry32(w * 1009 + h * 7)
  const tints: Rgb[] = [[1, 1, 1], [1, 1, 1], [0.8, 0.88, 1], [1, 0.92, 0.8]]
  const list = Array.from({ length: n }, () => ({
    x: Math.floor(rnd() * w),
    y: Math.floor(rnd() * h),
    b: 0.1 + rnd() * rnd() * rnd() * 0.9,
    ph: rnd() * Math.PI * 2,
    c: tints[Math.floor(rnd() * tints.length)]!,
  }))
  state.stars = { w, h, list }
  return list
}

/** Dim for a body that waits for the person or rests. */
function statusDim(b: Body): number {
  const st = b.row.status
  if (st === 'waiting' || st === 'idle') return 0.5
  return 1
}

/** 0..1 how far the failed or stopped fade has gone. */
const fadeU = (b: Body) => (b.phase === 'fade' ? clamp01(b.phaseT / C.FADE_S) : 0)

/** The color of a body surface at view normal n. */
/** What surface() needs of a body that is the same at every pixel: worked out once per body. */
type SurfaceKey = { c: number; s: number; seed: number }

function surfaceKey(b: Body, t: number): SurfaceKey {
  const spin = b.level === 1 ? b.spinAngle : t * 0.3 + hash01(b.id, 'spin') * 6
  return { c: Math.cos(spin), s: Math.sin(spin), seed: hash01(b.id, 'tex') * 50 }
}

function surface(b: Body, fam: Family, n: Rgb, t: number, key: SurfaceKey): Rgb {
  const [dark, mid, light] = SURFACE[fam]
  // Turn the sphere with the body's spin. lon goes round the pole, lat from pole to pole.
  const c = key.c
  const s = key.s
  const x = n[0] * c - n[2] * s
  const z = n[0] * s + n[2] * c
  const y = n[1]
  const seed = key.seed
  if (b.level >= 2) {
    // Moons: cratered regolith in the family tint.
    const k = fbm(x * 3 + seed, y * 3, z * 3)
    const base = mix(grey(mid), mid, 0.35)
    const crater = noise3(x * 6 + seed, y * 6, z * 6) > 0.72 ? 0.65 : 1
    return scaleRgb(mix(scaleRgb(base, 0.6), grey(light), k), crater)
  }
  switch (fam) {
    case 'opus': {
      // A banded gas giant.
      const band = Math.sin(y * 11 + 1.4 * fbm(x * 2 + seed, y * 3, z * 2) * 3)
      const col = band > 0.3 ? light : band > -0.4 ? mid : dark
      const spot = Math.hypot(x - 0.35, y - 0.3, z - 0.6) < 0.28 ? 1 : 0
      return spot ? [0.85, 0.35, 0.2] : col
    }
    case 'sonnet': {
      // An ocean world with green and sand islands and white poles.
      const k = fbm(x * 2.2 + seed, y * 2.2, z * 2.2)
      if (Math.abs(y) > 0.86) return [0.92, 0.96, 1]
      if (k > 0.6) return k > 0.7 ? [0.62, 0.55, 0.36] : light
      return mix(dark, mid, clamp01((k - 0.2) * 2))
    }
    case 'haiku': {
      // An ice world with blue cracks.
      const k = fbm(x * 3 + seed, y * 3, z * 3)
      const crack = Math.abs(noise3(x * 5 + seed, y * 5, z * 5) - 0.5) < 0.04
      return crack ? dark : mix(mid, light, k)
    }
    case 'fable': {
      // A crystal world: flat facets that catch the light in turn.
      const fx = Math.round(x * 2.5)
      const fy = Math.round(y * 2.5)
      const fz = Math.round(z * 2.5)
      const f = hash01(`${fx},${fy},${fz}`, b.id)
      const glint = 0.5 + 0.5 * Math.sin(t * 2.5 + f * 12)
      return mix(dark, mix(mid, light, glint * glint), f)
    }
    default: {
      // A rocky desert world with craters.
      const k = fbm(x * 2.5 + seed, y * 2.5, z * 2.5)
      const crater = noise3(x * 5 + seed, y * 5, z * 5) > 0.7 ? 0.7 : 1
      return scaleRgb(mix(dark, light, k), crater)
    }
  }
}

/** Draw one shaded sphere. light is the direction to the sun in view space, or null for the sun itself. */
function drawSphere(cv: Canvas, b: Body, cx: number, cy: number, r: number, light: Rgb | null, t: number) {
  const fam = familyOf(b.row.model)
  const dim = statusDim(b)
  const fu = fadeU(b)
  const failed = b.row.status === 'failed'
  const stopped = b.row.status === 'stopped'
  const effort = effortLevel(b.row.effort)
  const x0 = Math.floor(cx - r - 1)
  const x1 = Math.ceil(cx + r + 1)
  const y0 = Math.floor(cy - r - 1)
  const y1 = Math.ceil(cy + r + 1)
  const flash = effort >= 4 && b.level === 1 && Math.sin(t * 7.3 + hash01(b.id, 'bolt') * 40) > 0.985
  const key = surfaceKey(b, t)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) / r
      const dy = (y + 0.5 - cy) / r
      const d2 = dx * dx + dy * dy
      const edge = clamp01((1 - Math.sqrt(d2)) * r + 0.5)
      if (edge <= 0) continue
      const nz = Math.sqrt(Math.max(0, 1 - d2))
      const n: Rgb = [dx, dy, nz]
      let c: Rgb
      if (light === null) {
        // The sun: hot core, limb darkening, slow boiling cells.
        const boil = noise3(dx * 3 + t * 0.4, dy * 3, nz * 3 + t * 0.25)
        const core = mix([1, 0.55, 0.1], [1, 0.97, 0.75], nz * 0.75 + boil * 0.35)
        c = core
      } else {
        const lit = n[0] * light[0] + n[1] * light[1] + n[2] * light[2]
        // The night side keeps some light, so a planet in front of the sun still shows.
        const diffuse = 0.3 + 0.7 * clamp01(lit)
        c = scaleRgb(surface(b, fam, n, t, key), diffuse * dim)
        // A thin bright rim on the lit side, like an atmosphere.
        const rim = Math.pow(1 - nz, 3) * (0.35 + 0.65 * clamp01(lit + 0.3))
        c = mix(c, ACCENT[fam], rim * 0.7)
        if (flash && clamp01(-lit) > 0.2 && noise3(dx * 4, dy * 4, t) > 0.6) c = [0.95, 0.95, 1]
        if (effort === 5 && b.level === 1 && Math.abs(dy) > 0.65) {
          // Auroras at the poles of a max-effort planet.
          const wave = 0.5 + 0.5 * Math.sin(dx * 9 + t * 3)
          c = mix(c, wave > 0.5 ? [0.3, 1, 0.6] : [0.9, 0.3, 1], 0.35 * wave)
        }
      }
      if (stopped) c = mix(c, grey(c), clamp01(fu * 1.5))
      if (failed) c = mix(c, FAILED, 0.5 + 0.5 * fu)
      cv.blend(x, y, c, edge * (1 - fu * fu))
    }
  }
}

/** Saturn-like rings for gas giants: a second cue for Opus that does not need color. */
function drawRing(cv: Canvas, b: Body, cx: number, cy: number, r: number, v: View, half: 'back' | 'front', LINE: number) {
  const tilt = 0.25 + v.sinEl * 0.35
  const steps = Math.max(24, Math.round((r / LINE) * 18))
  const dim = statusDim(b) * (1 - fadeU(b))
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2
    const isFront = Math.sin(a) > 0
    if ((half === 'front') !== isFront) continue
    for (const k of [1.4, 1.65, 1.85]) {
      // The same dedupe grid as the orbit lines: a point is one LINE by LINE block.
      const x = Math.floor((cx + Math.cos(a) * r * k) / LINE) * LINE
      const y = Math.floor((cy + Math.sin(a) * r * k * tilt) / LINE) * LINE
      cv.blendBlock(x, y, LINE, LINE, scaleRgb([0.95, 0.82, 0.6], (k === 1.65 ? 0.75 : 0.5) * dim), 0.7)
    }
  }
}

/** One placed label: text cells over the picture. */
type Label = { col: number; row: number; text: string; color: Rgb }

export type SceneOpts = {
  columns: number
  rows: number
  /** Animation time in seconds. */
  t: number
  /** Epoch ms, for run times. */
  now: number
  state: SceneState
  labels?: boolean
  /** How many pixels a cell holds. Default 'quadrant'. */
  pixels?: PixelMode
}

/** The raster grid. Thin features are half a cell wide; a box filter spreads them, so they get more light. */
const RASTER_GRID: Grid = { S: RASTER_S, line: RASTER_S / 2, gain: 2 }

/** A label as the drawing places it: sample coordinates of its left end and middle. */
type RawLabel = { x: number; y: number; text: string; color: Rgb }

/**
 * Render the world into terminal cells. columns and rows are the raster size in cells;
 * the sample canvas is columns * S by rows * 2S. t is the animation time in seconds.
 */
export function renderScene(w: World, tree: Tree, o: SceneOpts): Frame {
  const mode: PixelMode = o.pixels ?? 'quadrant'
  const S = RASTER_S
  // A star is one pixel of the mode: a quarter cell, or a half cell.
  const star = mode === 'quadrant' ? { gx: o.columns * 2, gy: o.rows * 2, w: S / 2, h: S } : { gx: o.columns, gy: o.rows * 2, w: S, h: S }
  const { cv, labels } = draw(w, tree, o, RASTER_GRID, star)
  const cells = labels.map((l) => ({ col: Math.round(l.x / S), row: Math.floor(l.y / (2 * S)), text: l.text, color: l.color }))
  return encode(cv, o.columns, o.rows, mode, placeLabels(cells, o.columns, o.rows))
}

/**
 * The most pixels an image frame may hold. A frame costs about 0.15 ms per thousand pixels in the
 * hook runtime (measured 2026-11-29), so this keeps a frame near 20 ms.
 */
const IMAGE_PIXEL_BUDGET = 150_000
/** Image limits from the host: at most 255 cells and 2048 pixels on a side. */
export const IMAGE_MAX_CELLS = 255
const IMAGE_MAX_PX = 2048

/**
 * Image pixels across one cell (a cell is S by 2S pixels) for a picture of columns by rows.
 * It depends on the size alone, so it stays the same from frame to frame.
 */
export function imageScale(columns: number, rows: number): number {
  // 5 or 6 pixels across a cell keeps a label about one row tall. A big pane takes fewer, for speed.
  for (let s = 6; s > 2; s--) {
    if (columns * s * rows * 2 * s <= IMAGE_PIXEL_BUDGET && columns * s <= IMAGE_MAX_PX && rows * 2 * s <= IMAGE_MAX_PX) return s
  }
  return 2
}

export type ImageFrame = { width: number; height: number; rgb: Uint8Array }

/**
 * Render the world into an RGB image of columns * S by rows * 2S pixels, S from imageScale.
 * The image is drawn at its own size: the spheres already shade their edges by coverage, and
 * a bigger canvas costs too much on the host thread. Labels are drawn last, with the bitmap font.
 */
export function renderImage(w: World, tree: Tree, o: SceneOpts): ImageFrame {
  const S = imageScale(o.columns, o.rows)
  // Thin features are one image pixel wide, and nothing spreads them, so they need no extra light.
  const grid: Grid = { S, line: 1, gain: 1 }
  const dot = Math.max(1, Math.round(S / 3))
  const { cv, labels } = draw(w, tree, o, grid, { gx: o.columns * 2, gy: o.rows * 2, w: dot, h: dot })
  const width = o.columns * S
  const height = o.rows * 2 * S
  const rgb = new Uint8Array(width * height * 3)
  for (let i = 0; i < rgb.length; i++) {
    const v = cv.px[i]!
    rgb[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255)
  }
  drawImageLabels(rgb, width, height, labels)
  return { width, height, rgb }
}

/** Draw the labels into the image: a dark box, then the text. A label that overlaps a placed one is dropped. */
function drawImageLabels(rgb: Uint8Array, width: number, height: number, labels: RawLabel[]): void {
  const placed: Array<[number, number, number, number]> = []
  for (const l of labels) {
    const text = Array.from(l.text).slice(0, 14).join('')
    if (text.trim() === '') continue
    const tw = textWidth(text)
    // The box: one pixel of padding round the text.
    let x0 = Math.round(l.x) - 1
    const y0 = Math.round(l.y - FONT_H / 2) - 1
    const bw = tw + 2
    const bh = FONT_H + 2
    if (x0 + bw > width) x0 = width - bw
    if (x0 < 0 || y0 < 0 || y0 + bh > height) continue
    if (placed.some(([px, py, pw, ph]) => x0 < px + pw + 2 && px < x0 + bw + 2 && y0 < py + ph && py < y0 + bh)) continue
    placed.push([x0, y0, bw, bh])
    for (let y = y0; y < y0 + bh; y++) {
      for (let x = x0; x < x0 + bw; x++) {
        const i = (y * width + x) * 3
        rgb[i] = rgb[i]! * 0.2
        rgb[i + 1] = rgb[i + 1]! * 0.2
        rgb[i + 2] = rgb[i + 2]! * 0.2
      }
    }
    const c = [Math.round(l.color[0] * 255), Math.round(l.color[1] * 255), Math.round(l.color[2] * 255)]
    drawText(text, x0 + 1, y0 + 1, (x, y) => {
      const i = (y * width + x) * 3
      rgb[i] = c[0]!
      rgb[i + 1] = c[1]!
      rgb[i + 2] = c[2]!
    })
  }
}

/** How a star shows: on a gx by gy grid over the picture, as a w by h block of samples. */
type StarStyle = { gx: number; gy: number; w: number; h: number }

/** Draw the world on a sample canvas of columns * g.S by rows * 2 * g.S. Returns the canvas and the labels to place. */
function draw(w: World, tree: Tree, o: SceneOpts, g: Grid, star: StarStyle): { cv: Canvas; labels: RawLabel[] } {
  const S = g.S
  const LINE = g.line
  const W = o.columns * S
  const H = o.rows * 2 * S
  const cv = new Canvas(W, H, o.state.samples)
  o.state.samples = cv.px
  cv.fill(SPACE_BG)
  const t = o.t

  // The star field twinkles slowly. The caller asks one star per 55 cells.
  const sw = W / star.gx
  const sh = H / star.gy
  for (const s of stars(o.state, star.gx, star.gy, Math.round((o.columns * o.rows * 2) / 110))) {
    const tw = 0.6 + 0.4 * Math.sin(t * (0.8 + s.b) + s.ph)
    cv.addBlock(s.x * sw + (sw - star.w) / 2, s.y * sh + (sh - star.h) / 2, star.w, star.h, s.c, s.b * tw * 0.7)
  }

  // A flatter view in a wide, short pane, and a steeper one in a tall pane.
  const sinEl = Math.min(0.8, Math.max(0.3, (H / W) * 0.75))
  const cosEl = Math.sqrt(1 - sinEl * sinEl)
  const R = systemRadius(tree)
  const target = Math.min((W / 2 - 2 * S) / R, (H / 2 - 2 * S) / (R * sinEl + 1))
  // The eased zoom is kept in half-cell units, so a change of grid does not make it jump.
  const goal = target / S
  o.state.scale = o.state.scale === null ? goal : o.state.scale + (goal - o.state.scale) * 0.08
  const v: View = { cx: W / 2, cy: H / 2, s: o.state.scale * S, sinEl, cosEl }
  const pos = screenPositions(w, tree, v)
  const bodies = [...w.bodies.values()].filter((b) => b.phase !== 'gone')

  // Orbit rings and trails, under the bodies.
  for (const b of bodies) {
    if (b.parentId === null || b.row.parentId === null || b.phase === 'spiral') continue
    const parent = pos.get(b.parentId)
    if (!parent) continue
    const fam = familyOf(b.row.model)
    const { e, inc, node, argPeri } = b.el
    const fade = 1 - fadeU(b)
    // A point on the orbit, on the LINE grid.
    const at = (L: number): [number, number] => {
      const q = toView(v, spread(b.level, orbitPosition(b.a.x, e, inc, node, argPeri, L)))
      return [Math.floor((parent[0] + q[0] * v.s) / LINE), Math.floor((parent[1] + q[1] * v.s) / LINE)]
    }
    const LW = W / LINE + 1
    const steps = Math.max(48, Math.round((spreadRadius(b.level, b.a.x) * v.s * 9) / LINE))
    let last = -1
    for (let i = 0; i < steps; i++) {
      const [x, y] = at((i / steps) * Math.PI * 2)
      const key = y * LW + x
      if (key === last) continue
      last = key
      cv.addBlock(x * LINE, y * LINE, LINE, LINE, ACCENT[fam], (b.level >= 2 ? 0.08 : 0.11) * fade * g.gain)
    }
    // The trail grows with run time, behind the body along its orbit.
    const arc = (trailArcDeg(o.now - b.row.start) * Math.PI) / 180
    const n = Math.max(12, Math.round((arc * spreadRadius(b.level, b.a.x) * v.s * 2.5) / LINE))
    last = -1
    for (let i = 1; i <= n; i++) {
      const u = i / n
      const [x, y] = at(b.L - arc * u)
      const key = y * LW + x
      if (key === last) continue
      last = key
      cv.addBlock(x * LINE, y * LINE, LINE, LINE, ACCENT[fam], 0.5 * (1 - u) * (1 - u) * fade * statusDim(b) * g.gain)
    }
  }

  // The sun's corona, under everything else.
  const sun = bodies.find((b) => b.row.parentId === null)
  const sunPos = sun ? pos.get(sun.id) : undefined
  if (sun && sunPos) {
    const r = pixelRadius(sun, v.s, H, g.S)
    const flicker = 0.85 + 0.15 * Math.sin(t * 1.7) * Math.sin(t * 2.9 + 1)
    cv.glow(sunPos[0], sunPos[1], r * 3.2, [1, 0.55, 0.15], 0.28 * flicker)
    cv.glow(sunPos[0], sunPos[1], r * 1.9, [1, 0.8, 0.4], 0.35 * flicker)
  }

  // Bodies from far to near, so a planet passes behind the sun.
  const order = bodies
    .map((b) => ({ b, p: pos.get(b.id)! }))
    .filter((x) => x.p !== undefined)
    .sort((a, b) => a.p[2] - b.p[2])
  const labels: RawLabel[] = []
  for (const { b, p } of order) {
    const r = pixelRadius(b, v.s, H, g.S) * (b.phase === 'fade' && b.row.status === 'failed' ? 1 + fadeU(b) * 0.4 : 1)
    if (r <= 0) continue
    const fam = familyOf(b.row.model)
    const isSun = b.row.parentId === null
    // A forming body grows out of a glow.
    if (b.phase === 'forming') {
      const u = clamp01(b.phaseT / C.FORM_S)
      cv.glow(p[0], p[1], r * 3, ACCENT[fam], 0.6 * (1 - u))
    }
    // A failed body bursts: a red ring that grows and fades.
    if (b.phase === 'fade' && b.row.status === 'failed') {
      const u = fadeU(b)
      const rr = r * (1.5 + u * 4)
      const k = Math.max(48, Math.round((rr * 2 * Math.PI) / LINE))
      for (let i = 0; i < k; i++) {
        const a = (i / k) * Math.PI * 2
        cv.blendBlock(p[0] + Math.cos(a) * rr, p[1] + Math.sin(a) * rr, LINE, LINE, FAILED, 0.9 * (1 - u))
      }
    }
    // A done body glows gold while it falls into its parent.
    if (b.phase === 'spiral') cv.glow(p[0], p[1], r * 2.5, [1, 0.85, 0.4], 0.35)
    // A context window 80% full or more: a red halo that pulses.
    const fill = b.row.tokens !== null && b.row.window ? b.row.tokens / b.row.window : 0
    if (fill >= 0.8 && (b.phase === 'orbit' || b.phase === 'forming')) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 3)
      cv.glow(p[0], p[1], r * 2.2, [1, 0.15, 0.1], 0.25 + 0.3 * pulse)
    }
    const isGiant = !isSun && b.level === 1 && fam === 'opus'
    if (isGiant) drawRing(cv, b, p[0], p[1], r, v, 'back', g.line)
    let light: Rgb | null = null
    if (!isSun) {
      const world = b.world
      const len = Math.hypot(world[0], world[1], world[2]) || 1
      light = toView(v, [-world[0] / len, -world[1] / len, -world[2] / len])
      // The screen spread moves bodies, so aim the light at the drawn sun as well.
      if (sunPos) {
        const sx = sunPos[0] - p[0]
        const sy = sunPos[1] - p[1]
        const sl = Math.hypot(sx, sy) || 1
        light = [sx / sl * 0.8, sy / sl * 0.8, light[2] * 0.6 + 0.15]
        const ll = Math.hypot(...light) || 1
        light = [light[0] / ll, light[1] / ll, light[2] / ll]
      }
    }
    drawSphere(cv, b, p[0], p[1], r, light, t)
    if (isGiant) drawRing(cv, b, p[0], p[1], r, v, 'front', g.line)
    if (o.labels !== false && !isSun && b.level <= 2 && b.phase !== 'fade') {
      labels.push({ x: p[0] + r + S, y: p[1], text: b.row.name, color: mix(ACCENT[fam], [1, 1, 1], 0.6) })
    }
  }
  return { cv, labels }
}

/** Keep labels inside the raster and off each other. A label that does not fit is dropped. */
function placeLabels(list: Label[], columns: number, rows: number): Label[] {
  const used = new Uint8Array(columns * rows)
  const out: Label[] = []
  for (const l of list) {
    // One cell per code point: an emoji is one dot, not two.
    const text = Array.from(l.text).slice(0, 14).map((ch) => (/^[\x20-\x7e]$/.test(ch) ? ch : '·')).join('')
    if (l.row < 0 || l.row >= rows) continue
    let col = l.col
    if (col + text.length > columns) col = columns - text.length
    if (col < 0) continue
    let free = true
    for (let i = -1; i <= text.length; i++) {
      const c = col + i
      if (c >= 0 && c < columns && used[l.row * columns + c]) free = false
    }
    if (!free) continue
    for (let i = 0; i < text.length; i++) used[l.row * columns + col + i] = 1
    out.push({ ...l, col, text })
  }
  return out
}

/** Write the mean color of a block of samples into out at offset o. */
function meanInto(cv: Canvas, x0: number, y0: number, w: number, h: number, out: Float64Array, o: number): void {
  let r = 0
  let g = 0
  let b = 0
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * cv.w + x) * 3
      r += cv.px[i]!
      g += cv.px[i + 1]!
      b += cv.px[i + 2]!
    }
  }
  const n = w * h
  out[o] = r / n
  out[o + 1] = g / n
  out[o + 2] = b / n
}

const packOf = (p: Float64Array, o: number) => pack3(p[o]!, p[o + 1]!, p[o + 2]!)

/**
 * Write the cell that shows n pixels (RGB triples in pix) best: the two colors and the
 * foreground mask of the split with the least squared error. The pair is in a fixed order
 * (fg > bg once packed), so a cell and its inverse use the same color pair.
 */
function fitCell(pix: Float64Array, n: number, glyphs: readonly number[], words: Uint32Array, at: number): void {
  // Most cells are plain sky: all pixels pack to one color.
  const first = packOf(pix, 0)
  let same = true
  for (let k = 1; k < n && same; k++) same = packOf(pix, k * 3) === first
  if (same) {
    words[at] = SPACE
    words[at + 1] = DEFAULT
    words[at + 2] = first
    return
  }
  let best = 1
  let bestErr = Infinity
  let fr = 0, fgr = 0, fb = 0, br = 0, bgr = 0, bb = 0
  // The top bit stays in the background: each split once.
  for (let m = 1; m < 1 << (n - 1); m++) {
    let ar = 0, ag = 0, ab = 0, cr = 0, cg = 0, cb = 0, na = 0
    for (let k = 0; k < n; k++) {
      const o = k * 3
      if (m & (1 << k)) {
        ar += pix[o]!
        ag += pix[o + 1]!
        ab += pix[o + 2]!
        na++
      } else {
        cr += pix[o]!
        cg += pix[o + 1]!
        cb += pix[o + 2]!
      }
    }
    const nc = n - na
    ar /= na
    ag /= na
    ab /= na
    cr /= nc
    cg /= nc
    cb /= nc
    let err = 0
    for (let k = 0; k < n; k++) {
      const o = k * 3
      const on = (m & (1 << k)) !== 0
      err += (pix[o]! - (on ? ar : cr)) ** 2 + (pix[o + 1]! - (on ? ag : cg)) ** 2 + (pix[o + 2]! - (on ? ab : cb)) ** 2
    }
    if (err < bestErr) {
      bestErr = err
      best = m
      fr = ar
      fgr = ag
      fb = ab
      br = cr
      bgr = cg
      bb = cb
    }
  }
  let fg = pack3(fr, fgr, fb)
  let bg = pack3(br, bgr, bb)
  if (fg === bg) {
    words[at] = SPACE
    words[at + 1] = DEFAULT
    words[at + 2] = bg
    return
  }
  let mask = best
  if (fg < bg) {
    ;[fg, bg] = [bg, fg]
    mask = ((1 << n) - 1) ^ mask
  }
  words[at] = glyphs[mask]!
  words[at + 1] = fg
  words[at + 2] = bg
}

/** Turn the sample canvas and the labels into cell triplets [codePoint, fg, bg]. */
function encode(cv: Canvas, columns: number, rows: number, mode: PixelMode, labels: Label[]): Frame {
  const S = RASTER_S
  const words = new Uint32Array(columns * rows * 3)
  const quad = mode === 'quadrant'
  const glyphs = quad ? QUADRANT_GLYPH : HALF_GLYPH
  const n = quad ? 4 : 2
  const pw = quad ? S / 2 : S
  const pix = new Float64Array(n * 3)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x = col * S
      const y = row * 2 * S
      if (quad) {
        meanInto(cv, x, y, pw, S, pix, 0)
        meanInto(cv, x + pw, y, pw, S, pix, 3)
        meanInto(cv, x, y + S, pw, S, pix, 6)
        meanInto(cv, x + pw, y + S, pw, S, pix, 9)
      } else {
        meanInto(cv, x, y, S, S, pix, 0)
        meanInto(cv, x, y + S, S, S, pix, 3)
      }
      fitCell(pix, n, glyphs, words, (row * columns + col) * 3)
    }
  }
  const back = new Float64Array(3)
  for (const l of labels) {
    for (let k = 0; k < l.text.length; k++) {
      const col = l.col + k
      const i = (l.row * columns + col) * 3
      // placeLabels left printable ASCII and '·' only: one width-1 BMP character per cell.
      const code = l.text.charCodeAt(k)
      const cp = code >= 0x20 && code < 0x7f ? code : 0xb7
      words[i] = cp
      words[i + 1] = pack(l.color)
      // A dark backing, so the text reads over orbits, trails and bodies.
      meanInto(cv, col * S, l.row * 2 * S, S, 2 * S, back, 0)
      words[i + 2] = pack3(back[0]! * 0.15, back[1]! * 0.15, back[2]! * 0.15)
    }
  }
  return { columns, rows, words }
}

/** Standard padded base64 of the cell words, little-endian, as the Raster element takes them. */
export function encodeCells(words: Uint32Array): string {
  return toBase64(new Uint8Array(words.buffer, words.byteOffset, words.byteLength))
}
