import { C } from './constants'

const TWO_PI = 2 * Math.PI

/** Hash an id and a salt to a number in [0, 1). FNV-1a, then murmur3 fmix32. */
export function hash01(id: string, salt: string): number {
  let h = 0x811c9dc5
  const s = `${id}\u0000${salt}`
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export type OrbitElements = {
  e: number
  inc: number
  node: number
  argPeri: number
  phase0: number
  tilt: number
  spin: number
}

/** Give each id fixed orbit elements, so the layout is the same after a reload. */
export function orbitElements(id: string): OrbitElements {
  return {
    e: hash01(id, 'e') * C.E_MAX,
    inc: hash01(id, 'inc') * ((C.INC_MAX_DEG * Math.PI) / 180),
    node: hash01(id, 'node') * TWO_PI,
    argPeri: hash01(id, 'argPeri') * TWO_PI,
    phase0: hash01(id, 'phase0') * TWO_PI,
    tilt: hash01(id, 'tilt') * C.TILT_MAX,
    spin: C.SPIN_MIN + hash01(id, 'spin') * (C.SPIN_MAX - C.SPIN_MIN),
  }
}

/** A small seeded random number generator that returns 0 to 1. */
export function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
