// The hierarchical Kepler system. Renderers read World each frame.
import type { AgentRow, Snapshot, Status } from '../../../plugin/contract/snapshot'
import { C, atLevel } from './constants'
import { orbitElements, type OrbitElements } from './hash'
import { meanMotion, orbitPosition, systemFloorFactor } from './kepler'
import { byStart, placeChildren, type LayoutNode } from './layout'
import { displayRadius, massRatio } from './mass'
import { stepSpring, type Spring } from './spring'

export type Vec3 = [number, number, number]
export type Phase = 'forming' | 'orbit' | 'spiral' | 'fade' | 'gone'

/** The fixed path of a done body, in its parent's frame. */
export type SpiralPath = { rho0: number; theta0: number; y0: number; lift: number; nu: number }

export type Body = {
  id: string
  parentId: string | null
  level: number
  row: AgentRow
  /** Display radius. */
  r: Spring
  /** Dynamical mass. */
  mu: Spring
  /** Semi-major axis. */
  a: Spring
  /** Mean anomaly. */
  L: number
  el: OrbitElements
  phase: Phase
  phaseT: number
  /** The number of snapshots in a row that did not have this body's row. */
  missing: number
  /** Position relative to the parent body's world position. */
  local: Vec3
  /** Barycenter of this body's subtree, in world space. */
  bary: Vec3
  /** This body's own position, in world space. */
  world: Vec3
  /** Planets: spin angle about the tilted axis. Moons: the yaw that faces the parent. */
  spinAngle: number
  /** Mean motion after the period floor. */
  nu: number
  /** The slot (target semi-major axis) from the last layout. */
  slot: number
  /** The system extent from the last layout. */
  extent: number
  /** An offset that keeps the position continuous after a frame change. It decays to 0. */
  snap: [Spring, Spring, Spring]
  /** Set while the body follows its done spiral, and kept when that ends. */
  spiral: SpiralPath | null
}

export type World = { bodies: Map<string, Body>; t: number }

const ENDED: ReadonlySet<Status> = new Set(['done', 'failed', 'stopped'])
const INC_MAX = (C.INC_MAX_DEG * Math.PI) / 180
const ORIGIN: Vec3 = [0, 0, 0]

/** Phases that hold a slot in the layout. */
const inLayout = (b: Body) => b.phase === 'forming' || b.phase === 'orbit' || b.phase === 'fade'
const isSun = (b: Body) => b.row.parentId === null
const isLive = (b: Body) => b.phase === 'forming' || b.phase === 'orbit'

export function createWorld(): World {
  return { bodies: new Map(), t: 0 }
}

// ---- Structure ----

/** Parent-to-children index. Build it once per frame with buildTree and pass it to wobbleOffset. */
export type Tree = { roots: Body[]; kids: Map<string, Body[]> }

export function buildTree(w: World): Tree {
  return tree(w)
}

function tree(w: World): Tree {
  const kids = new Map<string, Body[]>()
  const roots: Body[] = []
  for (const b of w.bodies.values()) {
    if (b.parentId === null) roots.push(b)
    else {
      const list = kids.get(b.parentId)
      if (list) list.push(b)
      else kids.set(b.parentId, [b])
    }
  }
  const order = (p: Body, q: Body) => byStart({ id: p.id, start: p.row.start }, { id: q.id, start: q.row.start })
  for (const list of kids.values()) list.sort(order)
  roots.sort(order)
  return { roots, kids }
}

function findSun(w: World): Body | undefined {
  for (const b of w.bodies.values()) if (isSun(b)) return b
  return undefined
}

/** Set each body's level from its parent chain. The sun is 0. A body with no sun is 1. */
function setLevels(t: Tree): void {
  const visit = (b: Body, level: number) => {
    b.level = level
    for (const c of t.kids.get(b.id) ?? []) visit(c, level + 1)
  }
  for (const r of t.roots) visit(r, isSun(r) ? 0 : 1)
}

function parentMass(w: World, b: Body): number {
  return b.parentId === null ? C.P_SUN : (w.bodies.get(b.parentId)?.mu.x ?? C.P_SUN)
}

// ---- Targets and layout ----

/** Spring targets for radius and mass, top-down. A child's mass is its parent's mass times q. */
function stepTargets(w: World, t: Tree, h: number): void {
  const visit = (b: Body, muParent: number) => {
    const alive = b.phase === 'forming' || b.phase === 'orbit'
    const muTarget = isSun(b) ? C.P_SUN : alive ? muParent * massRatio(b.row.tokens) : 0
    const rTarget = alive || b.phase === 'fade' ? displayRadius(b.row.tokens, b.level) : 0
    if (h > 0) {
      b.r = stepSpring(b.r, rTarget, h, C.SPRING_OMEGA)
      b.mu = isSun(b) ? { x: C.P_SUN, v: 0 } : stepSpring(b.mu, muTarget, h, C.SPRING_OMEGA)
    }
    const muChild = isSun(b) ? C.P_SUN : muParent * massRatio(b.row.tokens)
    for (const c of t.kids.get(b.id) ?? []) visit(c, muChild)
  }
  for (const r of t.roots) visit(r, C.P_SUN)
}

function layoutNode(b: Body, t: Tree): LayoutNode {
  return {
    id: b.id,
    level: b.level,
    radius: b.r.x,
    mu: b.mu.x,
    e: b.el.e,
    start: b.row.start,
    children: (t.kids.get(b.id) ?? []).filter(inLayout).map((c) => layoutNode(c, t)),
  }
}

/** Set slot and extent for every body that holds a slot. Layout reads current spring values. */
function layout(w: World, t: Tree): void {
  const place = (n: LayoutNode) => {
    for (const p of placeChildren(n, n.mu)) {
      const b = w.bodies.get(p.id)
      if (!b) continue
      b.slot = p.a
      b.extent = p.extent
    }
    for (const c of n.children) place(c)
  }
  for (const r of t.roots) if (isSun(r)) place(layoutNode(r, t))
  // With no sun, parentless bodies orbit an empty center at the origin.
  const loose = t.roots.filter((r) => !isSun(r) && inLayout(r))
  if (loose.length > 0)
    place({ id: '', level: 0, radius: 0, mu: C.P_SUN, e: 0, start: 0, children: loose.map((r) => layoutNode(r, t)) })
}

// ---- Motion ----

/** Mean motion for each system, with one floor factor for all children of a system. */
function setMeanMotion(w: World, t: Tree): void {
  const systems: Body[][] = [...t.kids.values(), t.roots.filter((r) => !isSun(r))]
  for (const kids of systems) {
    const orbiting = kids.filter((b) => !isSun(b) && b.spiral === null && b.a.x > C.MASS_EPS)
    if (orbiting.length === 0) continue
    const raw = orbiting.map((b) => meanMotion(b.level, parentMass(w, b), b.mu.x, b.a.x))
    const held = orbiting.map((b, i) => (inLayout(b) ? i : -1)).filter((i) => i >= 0)
    const inner = held.length ? held.reduce((m, i) => (orbiting[i]!.a.x < orbiting[m]!.a.x ? i : m)) : -1
    const f = inner >= 0 ? systemFloorFactor(orbiting[inner]!.level, raw[inner]!) : 1
    orbiting.forEach((b, i) => (b.nu = raw[i]! * f))
  }
}

const smooth = (u: number) => {
  const x = Math.min(1, Math.max(0, u))
  return x * x * (3 - 2 * x)
}

function spiralPoint(b: Body): Vec3 {
  const p = b.spiral!
  const u = Math.min(1, b.phaseT / C.DONE_SPIRAL_S)
  const U = C.SPIRAL_LIFT_U
  const y = p.y0 + (p.lift - p.y0) * smooth(u / U)
  const rho = u <= U ? p.rho0 : p.rho0 * (1 - smooth((u - U) / (1 - U)))
  const theta = p.theta0 + p.nu * Math.min(b.phaseT, C.DONE_SPIRAL_S)
  return [rho * Math.cos(theta), y, -rho * Math.sin(theta)]
}

function keplerPoint(b: Body): Vec3 {
  const { e, inc, node, argPeri } = b.el
  return orbitPosition(b.a.x, e, inc, node, argPeri, b.L)
}

function setLocal(b: Body): void {
  if (isSun(b)) {
    b.local = [0, 0, 0]
    return
  }
  const p = b.spiral ? spiralPoint(b) : keplerPoint(b)
  b.local = [p[0] + b.snap[0].x, p[1] + b.snap[1].x, p[2] + b.snap[2].x]
}

/**
 * Exact barycenters, top-down. For a body with children, its own position is
 * world = bary − Σ(Mᵢ·localᵢ) / (μ + ΣMᵢ), and child i has baryᵢ = world + localᵢ.
 * Then μ·world + Σ Mᵢ·baryᵢ = (μ + ΣMᵢ)·bary.
 */
function setPositions(w: World, t: Tree): void {
  const mass = new Map<string, number>()
  const subtree = (b: Body): number => {
    let m = b.mu.x
    for (const c of t.kids.get(b.id) ?? []) m += subtree(c)
    mass.set(b.id, m)
    return m
  }
  for (const r of t.roots) subtree(r)
  const place = (b: Body, bary: Vec3) => {
    b.bary = bary
    const kids = t.kids.get(b.id) ?? []
    const total = mass.get(b.id)!
    const moment: Vec3 = [0, 0, 0]
    for (const c of kids) {
      const m = mass.get(c.id)!
      for (let k = 0; k < 3; k++) moment[k]! += m * c.local[k]!
    }
    b.world =
      total > C.MASS_EPS
        ? [bary[0] - moment[0] / total, bary[1] - moment[1] / total, bary[2] - moment[2] / total]
        : [...bary]
    for (const c of kids) place(c, [b.world[0] + c.local[0], b.world[1] + c.local[1], b.world[2] + c.local[2]])
  }
  for (const r of t.roots) {
    setLocal(r)
    const walk = (b: Body) => {
      for (const c of t.kids.get(b.id) ?? []) {
        setLocal(c)
        walk(c)
      }
    }
    walk(r)
    place(r, isSun(r) ? [0, 0, 0] : [...r.local])
  }
}

// ---- Phase changes ----

/** Put a body on its own orbit near position p (parent frame). keepWorlds then sets the snap offset. */
function enterOrbit(b: Body, p: Vec3): void {
  const { e, inc, node, argPeri } = b.el
  // Undo orbitPosition: page [x, y, z] is orbit-space [px, pz, -py].
  const px = p[0]
  const py = -p[2]
  const pz = p[1]
  const cn = Math.cos(node)
  const sn = Math.sin(node)
  const ci = Math.cos(inc)
  const si = Math.sin(inc)
  const x1 = px * cn + py * sn
  const y1 = (-px * sn + py * cn) * ci + pz * si
  const cw = Math.cos(argPeri)
  const sw = Math.sin(argPeri)
  const x0 = x1 * cw + y1 * sw
  const y0 = -x1 * sw + y1 * cw
  const dist = Math.max(Math.hypot(p[0], p[1], p[2]), 1e-6)
  let a = dist
  let E = 0
  for (let i = 0; i < 4; i++) {
    E = Math.atan2(y0 / Math.sqrt(1 - e * e), x0 / a + e)
    a = dist / (1 - e * Math.cos(E))
  }
  b.a = { x: a, v: 0 }
  b.L = E - e * Math.sin(E)
  b.spiral = null
}

/** Start the done spiral from the body's current position. */
function startSpiral(w: World, b: Body, t: Tree): void {
  const p = b.local
  const parent = b.parentId ? w.bodies.get(b.parentId) : undefined
  let maxInner = parent ? parent.r.x : 0
  const siblings = b.parentId ? (t.kids.get(b.parentId) ?? []) : t.roots
  for (const s of siblings) if (s !== b && inLayout(s) && s.a.x < b.a.x) maxInner = Math.max(maxInner, s.extent)
  const s = atLevel(C.LEVEL_SCALE, b.level)
  b.spiral = {
    rho0: Math.hypot(p[0], p[2]),
    theta0: Math.atan2(-p[2], p[0]),
    y0: p[1],
    lift: maxInner + b.a.x * Math.sin(INC_MAX) + C.SPIRAL_LIFT_MARGIN * s,
    nu: b.nu,
  }
  b.phase = 'spiral'
  b.phaseT = 0
}

function setPhase(b: Body, phase: Phase): void {
  b.phase = phase
  b.phaseT = 0
}

function newBody(r: AgentRow): Body {
  const el = orbitElements(r.id)
  const sun = r.parentId === null
  return {
    id: r.id,
    parentId: null,
    level: 0,
    row: r,
    r: { x: 0, v: 0 },
    mu: { x: sun ? C.P_SUN : 0, v: 0 },
    a: { x: 0, v: 0 },
    L: el.phase0,
    el,
    phase: ENDED.has(r.status) ? 'gone' : 'forming',
    phaseT: 0,
    missing: 0,
    local: [0, 0, 0],
    bary: [0, 0, 0],
    world: [0, 0, 0],
    spinAngle: 0,
    nu: 0,
    slot: 0,
    extent: 0,
    snap: [
      { x: 0, v: 0 },
      { x: 0, v: 0 },
      { x: 0, v: 0 },
    ],
    spiral: null,
  }
}

/**
 * The parent a row attaches to. A live body attaches to its nearest live
 * ancestor, so the moons of an ended planet join the planet's own system.
 * A parent that is not in the world gives the sun.
 */
function resolveParent(w: World, r: AgentRow, sun: Body | undefined, live: boolean): string | null {
  if (r.parentId === null) return null
  const fallback = sun && sun.id !== r.id ? sun.id : null
  if (!w.bodies.has(r.parentId)) return fallback
  // A loop in the parent chain also falls back to the sun.
  let p: string | null = r.parentId
  for (let i = 0; p !== null && i <= w.bodies.size; i++) {
    if (p === r.id) return fallback
    p = w.bodies.get(p)?.parentId ?? null
  }
  if (!live) return r.parentId
  let q = w.bodies.get(r.parentId)
  while (q && !isSun(q) && !isLive(q)) q = q.parentId === null ? undefined : w.bodies.get(q.parentId)
  return q ? q.id : fallback
}

/** Move a body to a new parent. Its world position stays; its orbit restarts in the new frame. */
function reparent(w: World, b: Body, parentId: string | null): void {
  const pw = parentId === null ? ORIGIN : w.bodies.get(parentId)!.world
  const p: Vec3 = [b.bary[0] - pw[0], b.bary[1] - pw[1], b.bary[2] - pw[2]]
  b.parentId = parentId
  // A spiral path belongs to the old parent. The body leaves the scene at once.
  if (b.phase === 'spiral') setPhase(b, 'gone')
  enterOrbit(b, p)
}

/**
 * Keep every world position after a change of structure (new parent, revive,
 * deletion). This is the inverse of setPositions: it takes the subtree
 * barycenters from the current world positions, then sets each snap offset so
 * that the next setPositions gives the same world positions.
 */
function keepWorlds(w: World, t: Tree): void {
  const bary = new Map<string, Vec3>()
  const mass = new Map<string, number>()
  const up = (b: Body): void => {
    let m = b.mu.x
    const sum: Vec3 = [b.mu.x * b.world[0], b.mu.x * b.world[1], b.mu.x * b.world[2]]
    for (const c of t.kids.get(b.id) ?? []) {
      up(c)
      const mc = mass.get(c.id)!
      const bc = bary.get(c.id)!
      for (let k = 0; k < 3; k++) sum[k]! += mc * bc[k]!
      m += mc
    }
    mass.set(b.id, m)
    bary.set(b.id, m > C.MASS_EPS ? [sum[0] / m, sum[1] / m, sum[2] / m] : [...b.world])
  }
  const down = (b: Body, parent: Vec3): void => {
    if (!isSun(b)) {
      const want = bary.get(b.id)!
      const p = b.spiral ? spiralPoint(b) : keplerPoint(b)
      for (let k = 0; k < 3; k++) b.snap[k]!.x = want[k]! - parent[k]! - p[k]!
    }
    for (const c of t.kids.get(b.id) ?? []) down(c, b.world)
  }
  for (const r of t.roots) {
    up(r)
    down(r, ORIGIN)
  }
}

/** Levels, slots, mean motion and positions, with no time step. */
function refresh(w: World): Tree {
  const t = tree(w)
  setLevels(t)
  layout(w, t)
  setMeanMotion(w, t)
  setPositions(w, t)
  return t
}

export function applySnapshot(w: World, s: Snapshot): World {
  const rows = new Map(s.agents.map((r) => [r.id, r]))

  // New bodies start at their slot with radius 0 and mass 0. They get positions
  // first, so that bodies which move into their frame can keep their place.
  const fresh = new Set<string>()
  for (const r of s.agents)
    if (!w.bodies.has(r.id)) {
      w.bodies.set(r.id, newBody(r))
      fresh.add(r.id)
    }
  let sun = findSun(w)
  for (const id of fresh) {
    const b = w.bodies.get(id)!
    b.parentId = resolveParent(w, b.row, sun, isLive(b))
  }
  if (fresh.size > 0) {
    const t = tree(w)
    setLevels(t)
    layout(w, t)
    for (const id of fresh) {
      const b = w.bodies.get(id)!
      b.a = { x: b.slot, v: 0 }
    }
    setMeanMotion(w, t)
    setPositions(w, t)
  }

  // Rows that are gone: live bodies leave, and gone bodies are deleted.
  let t = tree(w)
  for (const b of [...w.bodies.values()]) {
    if (rows.has(b.id)) continue
    b.missing++
    if (b.phase === 'forming' || b.phase === 'orbit') {
      if (b.parentId === null) setPhase(b, 'fade')
      else startSpiral(w, b, t)
    } else if (b.phase === 'gone' && b.missing >= 2) w.bodies.delete(b.id)
  }

  // Status of the rows that are present.
  t = tree(w)
  const back = new Set<string>()
  for (const r of s.agents) {
    const b = w.bodies.get(r.id)!
    b.row = r
    b.missing = 0
    if (fresh.has(b.id)) continue
    const live = b.phase === 'forming' || b.phase === 'orbit'
    if (isSun(b)) {
      // A sun that faded (for example after one empty snapshot at /clear)
      // comes back when its row is present again. Its radius grows from its
      // current value, so it does not jump.
      if (!live && !ENDED.has(r.status)) setPhase(b, 'forming')
      continue
    }
    if (ENDED.has(r.status)) {
      if (live && r.status === 'done') startSpiral(w, b, t)
      else if (live) setPhase(b, 'fade')
    } else if (!live) {
      // The row runs again: the same body comes back to its orbit. A gone body
      // is not drawn and has almost no mass, so it starts again at its slot.
      if (b.phase === 'gone') back.add(b.id)
      setPhase(b, 'orbit')
      enterOrbit(b, b.local)
    }
  }

  // Parents, after the status changes. A live body attaches to its nearest
  // live ancestor. A body that is not live keeps its parent while it exists.
  sun = findSun(w)
  for (const b of w.bodies.values()) {
    const r = rows.get(b.id)
    const lost = b.parentId !== null && !w.bodies.has(b.parentId)
    let want = b.parentId
    if (r && (isLive(b) || lost)) want = resolveParent(w, r, sun, isLive(b))
    else if (lost) want = sun?.id ?? null
    if (want === b.parentId) continue
    if (fresh.has(b.id)) b.parentId = want
    else reparent(w, b, want)
  }

  // A revived gone body moves to its slot first (it is not drawn). Then
  // keepWorlds holds every other body where it is.
  t = tree(w)
  setLevels(t)
  layout(w, t)
  for (const id of back) {
    const b = w.bodies.get(id)!
    // It starts again like a new body: radius 0 and mass 0 at its slot.
    b.a = { x: b.slot, v: 0 }
    b.r = { x: 0, v: 0 }
    b.mu = { x: 0, v: 0 }
    const k = keplerPoint(b)
    const pw = b.parentId === null ? ORIGIN : w.bodies.get(b.parentId)!.world
    b.world = [pw[0] + k[0], pw[1] + k[1], pw[2] + k[2]]
  }
  keepWorlds(w, t)
  refresh(w)
  return w
}

export function stepWorld(w: World, dt: number, speed = 1): World {
  // The clamp applies first, then the speed factor.
  const h = Math.min(Math.max(dt, 0), C.DT_MAX) * Math.max(speed, 0)
  w.t += h
  for (const b of w.bodies.values()) {
    b.phaseT += h
    if (b.phase === 'forming' && b.phaseT >= C.FORM_S && b.row.status !== 'forming') setPhase(b, 'orbit')
    else if (b.phase === 'spiral' && b.phaseT >= C.DONE_SPIRAL_S) b.phase = 'gone'
    else if (b.phase === 'fade' && b.phaseT >= C.FADE_S) b.phase = 'gone'
  }
  const t = tree(w)
  setLevels(t)
  stepTargets(w, t, h)
  layout(w, t)
  for (const b of w.bodies.values()) {
    if (inLayout(b) && !isSun(b)) b.a = stepSpring(b.a, b.slot, h, C.A_OMEGA)
    for (const s of b.snap) Object.assign(s, stepSpring(s, 0, h, C.SPRING_OMEGA))
  }
  setMeanMotion(w, t)
  for (const b of w.bodies.values()) if (!isSun(b) && b.spiral === null) b.L += b.nu * h
  setPositions(w, t)
  for (const b of w.bodies.values()) {
    if (b.level <= 1) b.spinAngle += b.el.spin * h
    else b.spinAngle = Math.atan2(-b.local[0], -b.local[2])
  }
  return w
}

/**
 * The render offset of a body from its subtree barycenter: (world − bary) times
 * gain, clamped to a quarter of the gap to its first child. The renderer draws
 * the body at bary + this offset. The simulation itself uses gain 1. Pass a tree
 * from buildTree when you call this for many bodies in one frame.
 */
export function wobbleOffset(w: World, id: string, gain: number = C.WOBBLE_GAIN, t: Tree = tree(w)): Vec3 {
  const b = w.bodies.get(id)
  if (!b) return [0, 0, 0]
  const d: Vec3 = [(b.world[0] - b.bary[0]) * gain, (b.world[1] - b.bary[1]) * gain, (b.world[2] - b.bary[2]) * gain]
  const first = t.kids.get(id)?.filter(inLayout)[0]
  if (!first) return [0, 0, 0]
  const gap = Math.max(0, first.a.x * (1 - first.el.e) - first.extent - b.r.x)
  const n = Math.hypot(d[0], d[1], d[2])
  const max = 0.25 * gap
  if (n <= max) return d
  const k = max / n
  return [d[0] * k, d[1] * k, d[2] * k]
}

/** The arc of an orbit trail in degrees. It grows with the body's age. */
export function trailArcDeg(ageMs: number): number {
  return Math.min(C.TRAIL_MAX_DEG, C.TRAIL_START_DEG + (C.TRAIL_PER_MIN_DEG * Math.max(0, ageMs)) / 60_000)
}

/** The dynamical mass of a body plus all bodies below it. */
export function subtreeMass(w: World, id: string): number {
  const b = w.bodies.get(id)
  if (!b) return 0
  let m = b.mu.x
  for (const c of w.bodies.values()) if (c.parentId === id) m += subtreeMass(w, c.id)
  return m
}
