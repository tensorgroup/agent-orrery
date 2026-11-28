// Planet looks: model family to surface type, effort to weather, and detail by screen size.
// This file has no renderer code, so the tests can read it.

export type Family = 'haiku' | 'sonnet' | 'opus' | 'fable' | 'other'
export type EffortLevel = 0 | 1 | 2 | 3 | 4 | 5

/** The family of a model id, by substring. An unknown or null model is 'other'. */
export function familyOf(model: string | null): Family {
  const m = (model ?? '').toLowerCase()
  for (const f of ['haiku', 'sonnet', 'opus', 'fable'] as const) if (m.includes(f)) return f
  return 'other'
}

const LEVELS: Record<string, EffortLevel> = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }

/** low 1 … max 5. A number, null or an unknown name is 0 (medium clouds). */
export function effortLevel(e: string | number | null): EffortLevel {
  return typeof e === 'string' ? (LEVELS[e.toLowerCase()] ?? 0) : 0
}

type Rgb = [number, number, number]

/**
 * Uniforms for the one planet surface shader. Colors are linear albedo, below 1.
 * kind: 0 ice, 1 ocean, 2 banded gas giant, 3 crystal, 4 rocky desert.
 * The baked alpha is a mask: specular for ice and water, glow for crystal faults.
 */
export type PlanetPreset = {
  kind: 0 | 1 | 2 | 3 | 4
  colA: Rgb
  colB: Rgb
  colC: Rgb
  /** Specular strength on the mask. */
  spec: number
  /** Linear HDR glow color of the mask. Keep it well below the bloom threshold. */
  glow: Rgb
  /** Atmosphere rim tint. */
  rim: Rgb
}

export const PLANET_PRESETS: Record<Family, PlanetPreset> = {
  haiku: {
    kind: 0,
    colA: [0.74, 0.83, 0.92],
    colB: [0.3, 0.5, 0.7],
    colC: [0.9, 0.93, 0.96],
    spec: 0.35,
    glow: [0, 0, 0],
    rim: [0.55, 0.75, 1.0],
  },
  sonnet: {
    kind: 1,
    colA: [0.01, 0.05, 0.16],
    colB: [0.2, 0.3, 0.1],
    colC: [0.5, 0.42, 0.26],
    spec: 0.5,
    glow: [0, 0, 0],
    rim: [0.35, 0.6, 1.0],
  },
  opus: {
    kind: 2,
    colA: [0.82, 0.66, 0.46],
    colB: [0.55, 0.3, 0.16],
    colC: [0.92, 0.86, 0.74],
    spec: 0,
    glow: [0, 0, 0],
    rim: [1.0, 0.8, 0.55],
  },
  fable: {
    kind: 3,
    colA: [0.1, 0.07, 0.2],
    colB: [0.28, 0.2, 0.45],
    colC: [0.55, 0.5, 0.7],
    spec: 0.6,
    glow: [0.45, 0.22, 0.75],
    rim: [0.7, 0.5, 1.0],
  },
  other: {
    kind: 4,
    colA: [0.5, 0.27, 0.13],
    colB: [0.72, 0.5, 0.3],
    colC: [0.32, 0.17, 0.09],
    spec: 0,
    glow: [0, 0, 0],
    rim: [1.0, 0.65, 0.45],
  },
}

/** Clouds for one effort level. cyclones is the number of storm swirls. */
export type Weather = {
  coverage: number
  /** rad/s, the drift of the clouds over the surface. */
  flowSpeed: number
  cyclones: number
  lightning: boolean
  aurora: boolean
}

const MEDIUM: Weather = { coverage: 0.3, flowSpeed: 0.04, cyclones: 0, lightning: false, aurora: false }

/** 0 and 2 are medium clouds. 1 is thin and calm. 3 adds cyclones, 4 lightning, 5 auroras. */
export const WEATHER: Record<EffortLevel, Weather> = {
  0: MEDIUM,
  1: { coverage: 0.18, flowSpeed: 0.015, cyclones: 0, lightning: false, aurora: false },
  2: MEDIUM,
  3: { coverage: 0.4, flowSpeed: 0.06, cyclones: 2, lightning: false, aurora: false },
  4: { coverage: 0.47, flowSpeed: 0.08, cyclones: 3, lightning: true, aurora: false },
  5: { coverage: 0.53, flowSpeed: 0.1, cyclones: 3, lightning: true, aurora: true },
}

/** Cloud noise octaves for a body of this radius on screen, in pixels. */
export function octavesFor(pixelRadius: number): number {
  if (pixelRadius < 8) return 2
  if (pixelRadius < 64) return 4
  return 6
}

/** The moon terrain of each family, by the spec. */
export type MoonTerrain = 'ice' | 'regolith' | 'basalt' | 'glassy' | 'rust'

/**
 * Uniforms for the one moon surface shader. Colors are linear albedo, below 1.
 * The values are tune values. Only the terrain names come from the spec.
 */
export type MoonPreset = {
  terrain: MoonTerrain
  /** The main ground. */
  colA: Rgb
  /** Dark plains, old crater floors and rille floors. */
  colB: Rgb
  /** Fresh ejecta and the rays of young craters. */
  colC: Rgb
  /** 0 to 1: the part of the surface in dark plains. */
  plains: number
  /** 0 to 1: the crater density. */
  craters: number
  /** 0 to 1: the rille amount. */
  rilles: number
  /** Height scale of the relief in the bump lighting. */
  relief: number
  /** Specular strength. */
  spec: number
}

export const MOON_PRESETS: Record<Family, MoonPreset> = {
  haiku: {
    terrain: 'ice',
    colA: [0.78, 0.84, 0.9],
    colB: [0.42, 0.56, 0.7],
    colC: [0.92, 0.95, 0.98],
    plains: 0.15,
    craters: 0.35,
    rilles: 0.9,
    relief: 0.7,
    spec: 0.25,
  },
  sonnet: {
    terrain: 'regolith',
    colA: [0.5, 0.48, 0.45],
    colB: [0.3, 0.29, 0.28],
    colC: [0.72, 0.7, 0.67],
    plains: 0.2,
    craters: 0.75,
    rilles: 0.35,
    relief: 1.0,
    spec: 0,
  },
  opus: {
    terrain: 'basalt',
    colA: [0.16, 0.155, 0.15],
    colB: [0.07, 0.068, 0.068],
    colC: [0.34, 0.33, 0.31],
    plains: 0.55,
    craters: 0.5,
    rilles: 0.8,
    relief: 1.0,
    spec: 0.05,
  },
  fable: {
    terrain: 'glassy',
    colA: [0.16, 0.12, 0.26],
    colB: [0.07, 0.05, 0.13],
    colC: [0.45, 0.4, 0.62],
    plains: 0.35,
    craters: 0.3,
    rilles: 0.5,
    relief: 0.6,
    spec: 0.55,
  },
  other: {
    terrain: 'rust',
    colA: [0.42, 0.2, 0.1],
    colB: [0.24, 0.11, 0.06],
    colC: [0.6, 0.36, 0.22],
    plains: 0.3,
    craters: 0.6,
    rilles: 0.55,
    relief: 0.9,
    spec: 0,
  },
}
