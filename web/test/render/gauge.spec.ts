// @vitest-environment jsdom
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { R } from '../../src/render/constants'
import { createGauges, gaugeGeometry, gaugeRadiusPx } from '../../src/render/gauge'
import { applySnapshot, createWorld, stepWorld } from '../../../plugin/sim/system'
import { row, snapshot } from '../fixtures/systems'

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

describe('moon rings in the overview', () => {
  function setup() {
    const w = createWorld()
    applySnapshot(w, snapshot([row('main', null, 120_000), row('p', 'main', 100_000), row('m', 'p', 40_000)]))
    for (let i = 0; i < 40; i++) stepWorld(w, 0.1)
    const pos = new Map([
      ['main', new THREE.Vector3(0, 0, 0)],
      ['p', new THREE.Vector3(10, 0, 0)],
      ['m', new THREE.Vector3(12, 0, 0)],
    ])
    const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 1000)
    camera.position.set(0, 0, 40)
    camera.updateMatrixWorld()
    const renderer = { domElement: { clientHeight: 800, height: 800 }, getPixelRatio: () => 1 } as unknown as THREE.WebGLRenderer
    const scene = new THREE.Scene()
    const g = createGauges({ scene, camera, renderer })
    const opacity = (id: string) => {
      const m = scene.children.find((o) => o.userData.bodyId === id) as THREE.Mesh
      return (m.material as THREE.ShaderMaterial).uniforms.uOpacity!.value as number
    }
    return { w, pos, g, opacity }
  }
  const view = (zoomNear: boolean, selected: string | null = null, hovered: string | null = null) => ({ zoomNear, selected, hovered })

  it('fades the moon ring when the view is not near', () => {
    const { w, pos, g, opacity } = setup()
    g.sync(w, pos, view(false))
    expect(opacity('p')).toBeGreaterThan(0.5)
    expect(opacity('m')).toBeCloseTo(R.GAUGE_MOON_FAR_OPACITY * opacity('p'))
  })
  it('keeps the moon ring full when the view is near', () => {
    const { w, pos, g, opacity } = setup()
    g.sync(w, pos, view(true))
    expect(opacity('m')).toBeCloseTo(opacity('p'))
  })
  it('keeps a selected or hovered moon ring full when not near', () => {
    const { w, pos, g, opacity } = setup()
    g.sync(w, pos, view(false, 'm'))
    expect(opacity('m')).toBeCloseTo(opacity('p'))
    g.sync(w, pos, view(false, null, 'm'))
    expect(opacity('m')).toBeCloseTo(opacity('p'))
  })
})
