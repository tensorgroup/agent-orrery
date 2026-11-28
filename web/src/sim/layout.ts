import { C, atLevel } from './constants'
import { hillTerm } from './mass'

/** One body for the slot layout. radius and mu are the current spring values. */
export type LayoutNode = {
  id: string
  level: number
  radius: number
  mu: number
  e: number
  start: number
  children: LayoutNode[]
}

/** The slot of one child: its semi-major axis and its own system extent. */
export type Placed = { id: string; a: number; extent: number }

/** Sort children by start time. The id breaks ties, so equal starts never swap. */
export function byStart<T extends { id: string; start: number }>(a: T, b: T): number {
  return a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** The Hill term of a child. A parent with no mass yet gives 0. */
function hill(level: number, mu: number, P: number): number {
  return P > C.MASS_EPS ? C.C_H * hillTerm(level, Math.max(0, mu), P) : 0
}

/**
 * The system extent of a body: its radius when it has no children, else the
 * apoapsis of its outermost child plus that child's own extent.
 */
export function systemExtent(n: LayoutNode, P: number): number {
  const placed = placeChildren(n, P)
  const last = placed[placed.length - 1]
  if (!last) return n.radius
  const c = n.children.find((k) => k.id === last.id)!
  return Math.max(n.radius, last.a * (1 + c.e) + last.extent)
}

/**
 * Give each child of parent a slot, in start order. P is the parent's mass.
 * Each gap adds the extents, the Hill terms and a margin, so gaps add and
 * the layout does not grow by a factor per slot.
 */
export function placeChildren(parent: LayoutNode, P: number): Placed[] {
  const kids = [...parent.children].sort(byStart)
  const out: Placed[] = []
  let prevApo = 0
  let prevX = 0
  let prevH = 0
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i]!
    const s = atLevel(C.LEVEL_SCALE, c.level)
    const X = systemExtent(c, c.mu)
    const h = hill(c.level, c.mu, P)
    const peri =
      i === 0
        ? parent.radius + C.FIRST_MARGIN * s + X
        : prevApo + prevX + X + prevH + h + C.GAP_MARGIN * s
    const a = peri / (1 - c.e)
    out.push({ id: c.id, a, extent: X })
    prevApo = a * (1 + c.e)
    prevX = X
    prevH = h
  }
  return out
}
