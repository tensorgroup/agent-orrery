// Eclipse occluders and the analytic sphere shadow.
// shadowFactor is the TypeScript twin of glsl/eclipse.glsl. Change both together.
import type { Body, Vec3, World } from '../../../plugin/sim/system'

/**
 * The bodies that can shadow this body: its children, and its parent when the parent
 * is not the sun. Nearest first (by simulation position), at most max.
 */
export function pickOccluders(world: World, id: string, max = 4): Body[] {
  const self = world.bodies.get(id)
  if (!self) return []
  const out: Body[] = []
  const usable = (b: Body) => b.phase !== 'gone' && b.r.x > 0
  for (const b of world.bodies.values()) if (b.parentId === id && usable(b)) out.push(b)
  const parent = self.parentId === null ? undefined : world.bodies.get(self.parentId)
  if (parent && parent.row.parentId !== null && usable(parent)) out.push(parent)
  const d2 = (b: Body) => {
    const dx = b.world[0] - self.world[0]
    const dy = b.world[1] - self.world[1]
    const dz = b.world[2] - self.world[2]
    return dx * dx + dy * dy + dz * dz
  }
  out.sort((a, b) => d2(a) - d2(b))
  return out.slice(0, Math.max(0, max))
}

export type Occluder = { c: Vec3; r: number }

const EPS = 1e-6

/** The part of the sun disk that one occluder leaves visible from p: 1 lit, 0 umbra. */
function oneShadow(p: Vec3, s: Vec3, sunR: number, c: Vec3, r: number): number {
  const sx = s[0] - p[0], sy = s[1] - p[1], sz = s[2] - p[2]
  const ox = c[0] - p[0], oy = c[1] - p[1], oz = c[2] - p[2]
  const ls = Math.hypot(sx, sy, sz)
  const lo = Math.hypot(ox, oy, oz)
  const dot = sx * ox + sy * oy + sz * oz
  // The occluder must be between p and the sun. p inside a sphere gets no shadow.
  if (ls <= Math.max(sunR, EPS) || lo <= Math.max(r, EPS) || dot <= 0 || lo >= ls) return 1
  const as = Math.asin(Math.min(sunR / ls, 1))
  const ao = Math.asin(Math.min(r / lo, 1))
  // The angle between the two directions. atan2 keeps small angles exact.
  const cx = sy * oz - sz * oy, cy = sz * ox - sx * oz, cz = sx * oy - sy * ox
  const d = Math.atan2(Math.hypot(cx, cy, cz), dot)
  if (d >= as + ao) return 1
  const inner = Math.abs(as - ao)
  const k = ao / Math.max(as, EPS)
  const least = ao >= as ? 0 : 1 - k * k // annular: the sun ring around the occluder
  if (d <= inner) return least
  const x = Math.min(Math.max((d - inner) / Math.max(as + ao - inner, EPS), 0), 1)
  return least + (1 - least) * x * x * (3 - 2 * x)
}

/** The sun light that reaches p past all occluders: 1 lit, 0 umbra, soft penumbra between. */
export function shadowFactor(p: Vec3, sunPos: Vec3, sunR: number, occ: readonly Occluder[]): number {
  let f = 1
  for (const o of occ) f *= oneShadow(p, sunPos, sunR, o.c, o.r)
  return f
}
