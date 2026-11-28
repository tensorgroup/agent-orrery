import { describe, expect, it } from 'vitest'
import { gaugeGeometry, gaugeRadiusPx } from '../../src/render/gauge'

describe('gaugeGeometry', () => {
  it('maps fill to an arc from the top, clockwise', () => {
    expect(gaugeGeometry(0, 0).arcEnd).toBe(0)
    expect(gaugeGeometry(0.5, 0).arcEnd).toBeCloseTo(Math.PI)
    expect(gaugeGeometry(1, 0).arcEnd).toBeCloseTo(2 * Math.PI)
  })
  it('clamps a fill outside 0 to 1', () => {
    expect(gaugeGeometry(1.7, 0).arcEnd).toBeCloseTo(2 * Math.PI)
    expect(gaugeGeometry(-0.2, 0).arcEnd).toBe(0)
  })
  it('makes the ring thick from 80 percent', () => {
    expect(gaugeGeometry(0.79, 0).thick).toBe(false)
    expect(gaugeGeometry(0.8, 0).thick).toBe(true)
    expect(gaugeGeometry(1, 0).thick).toBe(true)
  })
  it('draws a dashed ring when the fill is not known', () => {
    const g = gaugeGeometry(null, 3)
    expect(g.dashed).toBe(true)
    expect(g.arcEnd).toBe(0)
    expect(g.thick).toBe(false)
    expect(gaugeGeometry(0.5, 3).dashed).toBe(false)
  })
  it('gives one tick for each effort level', () => {
    for (const e of [0, 1, 2, 3, 4, 5] as const) expect(gaugeGeometry(0.5, e).ticks).toBe(e)
  })
})

describe('gaugeRadiusPx', () => {
  it('keeps a minimum size on screen when the body is tiny', () => {
    expect(gaugeRadiusPx(1.25 * 1, 0.5)).toBeGreaterThanOrEqual(10)
  })
  it('follows the body when it is large', () => {
    expect(gaugeRadiusPx(1.25, 200)).toBeCloseTo(250)
  })
  it('stays finite for a bad scale', () => {
    expect(Number.isFinite(gaugeRadiusPx(1, Number.NaN))).toBe(true)
  })
})
