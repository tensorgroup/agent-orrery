import { C, atLevel } from './constants'

/** Display radius from tokens. The density is constant. Null tokens count as 0. */
export function displayRadius(tokens: number | null, level: number): number {
  const t = Math.max(0, tokens ?? 0)
  const r = Math.min(C.R_MAX, Math.max(C.R_MIN, C.R0 * Math.cbrt(t / C.T_REF)))
  return r * atLevel(C.LEVEL_SCALE, Math.min(level, 3))
}

/** Dynamical mass as a fraction of the parent's mass. */
export function massRatio(tokens: number | null): number {
  const t = Math.max(0, tokens ?? 0)
  return C.Q_MIN + (C.Q_MAX - C.Q_MIN) * Math.min(1, t / C.T_SAT)
}

/** Hill radius term. It uses the level reference distance, not the body's own a. */
export function hillTerm(level: number, mu: number, P: number): number {
  return atLevel(C.A_LEVEL, level) * Math.cbrt(mu / (3 * P))
}
