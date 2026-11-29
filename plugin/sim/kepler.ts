import { C, atLevel } from './constants'

/** Solve E - e sin E = L for E with Newton steps. */
export function solveKepler(L: number, e: number): number {
  let E = e < 0.8 ? L : Math.PI * Math.sign(L || 1)
  for (let i = 0; i < 8; i++) {
    const d = (E - e * Math.sin(E) - L) / (1 - e * Math.cos(E))
    E -= d
    if (Math.abs(d) < 1e-10) break
  }
  return E
}

/** Position on an inclined ellipse around the origin. The y axis points up. */
export function orbitPosition(
  a: number,
  e: number,
  inc: number,
  node: number,
  argPeri: number,
  L: number,
): [number, number, number] {
  const E = solveKepler(L, e)
  const xo = a * (Math.cos(E) - e)
  const yo = a * Math.sqrt(1 - e * e) * Math.sin(E)
  const cw = Math.cos(argPeri)
  const sw = Math.sin(argPeri)
  const x1 = xo * cw - yo * sw
  const y1 = xo * sw + yo * cw
  const ci = Math.cos(inc)
  const si = Math.sin(inc)
  const cn = Math.cos(node)
  const sn = Math.sin(node)
  const px = x1 * cn - y1 * ci * sn
  const py = x1 * sn + y1 * ci * cn
  const pz = y1 * si
  // The orbit plane normal is the page y axis. Page z is -py, so a prograde
  // orbit turns counterclockwise seen from +y.
  return [px, pz, -py]
}

/** Kepler's third law with the per-level constant. */
export function meanMotion(level: number, P: number, mu: number, a: number): number {
  return Math.sqrt((atLevel(C.G_LEVEL, level) * (P + mu)) / a ** 3)
}

/** Factor (at most 1) that slows a whole system so its innermost period is at least the floor. */
export function systemFloorFactor(level: number, nuInnermost: number): number {
  const floor = atLevel(C.PERIOD_FLOOR_S, level)
  if (floor <= 0 || nuInnermost <= 0) return 1
  const period = (2 * Math.PI) / nuInnermost
  return period >= floor ? 1 : period / floor
}
