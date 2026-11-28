import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { pixelRadius, type PlanetStage } from '../../src/render/planet'

function stage(cssHeight: number, ratio: number): PlanetStage {
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100)
  camera.position.set(0, 0, 10)
  const renderer = {
    domElement: { height: cssHeight * ratio, clientHeight: cssHeight },
    getPixelRatio: () => ratio,
  } as unknown as THREE.WebGLRenderer
  return { camera, renderer } as unknown as PlanetStage
}

describe('pixelRadius', () => {
  it('is in CSS pixels, whatever the pixel ratio', () => {
    const p = new THREE.Vector3(0, 0, 0)
    // fov 90 at distance 10: tan(45°) = 1, so radius 1 is a tenth of the half height.
    expect(pixelRadius(stage(800, 1), p, 1)).toBeCloseTo(40, 6)
    expect(pixelRadius(stage(800, 2), p, 1)).toBeCloseTo(40, 6)
    expect(pixelRadius(stage(800, 1.5), p, 1)).toBeCloseTo(40, 6)
  })
})
