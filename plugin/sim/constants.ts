// All tune values for the simulation live here. Other files read C.*.

const A_LEVEL = [0, 12, 2.5, 1.2] as const
const PERIOD_REF_S = [0, 30, 10, 7] as const
const P_REF = [0, 1, 0.003, 0.000009] as const

export const C = {
  // Display radius.
  T_REF: 100_000,
  LEVEL_SCALE: [3.0, 1.0, 0.45, 0.3],
  R0: 1.0,
  R_MIN: 0.25,
  R_MAX: 2.2,

  // Dynamical mass.
  T_SAT: 1_000_000,
  Q_MIN: 0.001,
  Q_MAX: 0.01,
  P_SUN: 1,
  MASS_EPS: 1e-12, // a mass at or below this counts as 0 (no Hill term, no barycenter shift)

  // Slot layout.
  C_H: 1,
  FIRST_MARGIN: 1.5,
  GAP_MARGIN: 0.5,
  A_LEVEL: [...A_LEVEL],
  PERIOD_REF_S: [...PERIOD_REF_S],
  P_REF: [...P_REF],

  // Each level has its own G, set from one reference orbit.
  G_LEVEL: A_LEVEL.map((a, l) =>
    l === 0 ? 0 : (4 * Math.PI ** 2 * a ** 3) / (P_REF[l]! * PERIOD_REF_S[l]! ** 2),
  ),
  PERIOD_FLOOR_S: [0, 0, 6, 5],

  // Orbit elements.
  E_MAX: 0.02,
  INC_MAX_DEG: 4,
  TILT_MAX: 0.5, // rad, planet axis tilt
  SPIN_MIN: 0.2, // rad/s
  SPIN_MAX: 1.0, // rad/s

  // Smoothing.
  SPRING_OMEGA: 3, // radius and mass
  A_OMEGA: 1.5, // orbit radius, about 4 s
  WOBBLE_GAIN: 20,
  DT_MAX: 0.1,

  // Done bodies and trails.
  DONE_SPIRAL_S: 3,
  SPIRAL_LIFT_U: 0.3, // part of the spiral time that lifts the body before it moves in
  SPIRAL_LIFT_MARGIN: 0.5, // times level scale, added to the spiral lift height
  FADE_S: 1.5, // failed and stopped bodies fade in place
  FORM_S: 2, // a new body stays 'forming' at least this long
  TRAIL_START_DEG: 30,
  TRAIL_PER_MIN_DEG: 10,
  TRAIL_MAX_DEG: 330,
}

/** Read a per-level table. The level index clamps to the last entry. */
export function atLevel(table: readonly number[], level: number): number {
  const i = Math.max(0, Math.min(Math.floor(level), table.length - 1))
  return table[i] ?? 0
}
