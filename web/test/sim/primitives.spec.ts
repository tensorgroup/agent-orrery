import { describe, expect, it } from 'vitest'
import { C } from '../../../plugin/sim/constants'
import { hash01, orbitElements } from '../../../plugin/sim/hash'
import { meanMotion, orbitPosition, solveKepler, systemFloorFactor } from '../../../plugin/sim/kepler'
import { stepSpring } from '../../../plugin/sim/spring'
import { displayRadius, hillTerm, massRatio } from '../../../plugin/sim/mass'

describe('hash', () => {
  it('hash is stable and in range', () => {
    expect(hash01('abc', 'x')).toBe(hash01('abc', 'x'))
    expect(hash01('abc', 'x')).not.toBe(hash01('abc', 'y'))
    for (const id of ['', 'a', 'agent-1', 'ü', 'p'.repeat(500)]) {
      const h = hash01(id, 's')
      expect(h).toBeGreaterThanOrEqual(0)
      expect(h).toBeLessThan(1)
    }
  })

  it('hash spreads neighbor ids', () => {
    const ph = Array.from({ length: 9 }, (_, i) => orbitElements(`p${i + 1}`).phase0)
    for (let i = 0; i < ph.length; i++)
      for (let j = i + 1; j < ph.length; j++) {
        const d = Math.abs(ph[i]! - ph[j]!)
        expect(Math.min(d, 2 * Math.PI - d)).toBeGreaterThan(0.05)
      }
  })

  it('orbit elements respect E_MAX and INC_MAX', () => {
    for (let i = 0; i < 200; i++) {
      const o = orbitElements(`id-${i}`)
      expect(o.e).toBeGreaterThanOrEqual(0)
      expect(o.e).toBeLessThanOrEqual(C.E_MAX)
      expect(o.inc).toBeGreaterThanOrEqual(0)
      expect(o.inc).toBeLessThanOrEqual((C.INC_MAX_DEG * Math.PI) / 180)
      expect(o.tilt).toBeLessThan(C.TILT_MAX)
      expect(o.spin).toBeGreaterThanOrEqual(C.SPIN_MIN)
      expect(o.spin).toBeLessThan(C.SPIN_MAX)
      for (const k of ['node', 'argPeri', 'phase0'] as const) {
        expect(o[k]).toBeGreaterThanOrEqual(0)
        expect(o[k]).toBeLessThan(2 * Math.PI)
      }
    }
  })
})

describe('kepler', () => {
  it('solveKepler satisfies E - e sin E = L', () => {
    for (const e of [0, 0.01, 0.02, 0.5, 0.9])
      for (let L = -7; L <= 7; L += 0.37) {
        const E = solveKepler(L, e)
        expect(E - e * Math.sin(E)).toBeCloseTo(L, 9)
      }
  })

  it('orbitPosition at e=0 is a circle of radius a, flat when inc=0', () => {
    const [x, y, z] = orbitPosition(5, 0, 0, 0, 0, 0.7)
    expect(Math.hypot(x, z)).toBeCloseTo(5, 9)
    expect(y).toBeCloseTo(0, 12)
    const [, y2] = orbitPosition(5, 0, 0.07, 0.3, 0.2, 1.1)
    expect(Math.abs(y2)).toBeLessThanOrEqual(5 * Math.sin(0.07) + 1e-9)
  })

  it('the orbit turns counterclockwise seen from +y', () => {
    for (const L of [0, 1, 2.5, 4, 5.5]) {
      const p = orbitPosition(5, 0.01, 0, 0.4, 0.9, L)
      const q = orbitPosition(5, 0.01, 0, 0.4, 0.9, L + 1e-3)
      const crossY = p[2] * q[0] - p[0] * q[2]
      expect(crossY).toBeGreaterThan(0)
    }
  })

  it('periapsis is at L = 0 and apoapsis at L = pi', () => {
    const a = 7
    const e = 0.02
    expect(Math.hypot(...orbitPosition(a, e, 0.05, 0.3, 1.2, 0))).toBeCloseTo(a * (1 - e), 9)
    expect(Math.hypot(...orbitPosition(a, e, 0.05, 0.3, 1.2, Math.PI))).toBeCloseTo(a * (1 + e), 9)
  })

  it('Kepler III per level', () => {
    for (let l = 1; l <= 3; l++) {
      const a = 3.7
      const P = 0.8
      const mu = 0.004
      const nu = meanMotion(l, P, mu, a)
      expect((nu * nu * a ** 3) / (P + mu)).toBeCloseTo(C.G_LEVEL[l]!, 9)
    }
  })

  it('closer is faster', () => {
    expect(meanMotion(2, 0.003, 0, 2)).toBeGreaterThan(meanMotion(2, 0.003, 0, 3))
  })

  it('heavier parent is faster', () => {
    expect(meanMotion(2, 0.006, 0, 2.5)).toBeGreaterThan(meanMotion(2, 0.003, 0, 2.5))
  })

  it('reference periods', () => {
    const per = (l: number, a: number, P: number) => (2 * Math.PI) / meanMotion(l, P, 0, a)
    expect(per(1, 12, 1)).toBeCloseTo(30, 6)
    expect(per(2, 2.5, 0.003)).toBeCloseTo(10, 6)
    expect(per(3, 1.2, 9e-6)).toBeCloseTo(7, 6)
  })

  it('system floor', () => {
    expect(systemFloorFactor(2, (2 * Math.PI) / 3)).toBeCloseTo(0.5, 12)
    expect(systemFloorFactor(2, (2 * Math.PI) / 8)).toBe(1)
    expect(systemFloorFactor(1, (2 * Math.PI) / 1)).toBe(1)
  })
})

describe('spring', () => {
  it('spring is stable for dt of 60 s', () => {
    const s = stepSpring({ x: 0, v: 5 }, 10, 60, C.SPRING_OMEGA)
    expect(s.x).toBeCloseTo(10, 9)
    expect(Math.abs(s.v)).toBeLessThan(1e-9)
  })

  it('spring is exact for split steps', () => {
    let a = { x: 1, v: 0 }
    for (let i = 0; i < 10; i++) a = stepSpring(a, 4, 0.1, C.SPRING_OMEGA)
    const b = stepSpring({ x: 1, v: 0 }, 4, 1, C.SPRING_OMEGA)
    expect(a.x).toBeCloseTo(b.x, 9)
    expect(a.v).toBeCloseTo(b.v, 9)
  })

  it('spring settles to 2% in 2 s at SPRING_OMEGA', () => {
    const s = stepSpring({ x: 0, v: 0 }, 1, 2, C.SPRING_OMEGA)
    expect(Math.abs(1 - s.x)).toBeLessThan(0.02)
  })
})

describe('mass', () => {
  it('displayRadius grows and clamps', () => {
    expect(displayRadius(null, 1)).toBeCloseTo(C.R_MIN, 12)
    expect(displayRadius(0, 1)).toBeCloseTo(C.R_MIN, 12)
    expect(displayRadius(100_000, 1)).toBeCloseTo(1, 12)
    expect(displayRadius(500_000, 1)).toBeGreaterThan(displayRadius(100_000, 1))
    expect(displayRadius(1e12, 1)).toBeCloseTo(C.R_MAX, 12)
    expect(displayRadius(100_000, 2)).toBeCloseTo(0.45, 12)
    expect(displayRadius(100_000, 9)).toBeCloseTo(0.3, 12)
    expect(displayRadius(100_000, 0)).toBeCloseTo(3, 12)
  })

  it('massRatio grows to 1M tokens and clamps', () => {
    expect(massRatio(0)).toBeCloseTo(0.001, 12)
    expect(massRatio(null)).toBeCloseTo(0.001, 12)
    expect(massRatio(100_000)).toBeCloseTo(0.0019, 12)
    expect(massRatio(500_000)).toBeCloseTo(0.0055, 12)
    expect(massRatio(2_000_000)).toBeCloseTo(0.01, 12)
  })

  it('hillTerm uses the level reference distance', () => {
    expect(hillTerm(1, 0.03, 1)).toBeCloseTo(12 * Math.cbrt(0.01), 12)
  })
})
