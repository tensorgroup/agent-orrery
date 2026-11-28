import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { faceParent } from '../../src/render/moon'

describe('faceParent', () => {
  it('turns +z of the moon to the parent', () => {
    const o = new THREE.Object3D()
    const p = new THREE.Vector3(3, 0.5, -2)
    const pp = new THREE.Vector3(-1, 0, 4)
    faceParent(o, p, pp)
    const z = new THREE.Vector3(0, 0, 1).applyQuaternion(o.quaternion)
    const want = pp.clone().sub(p).normalize()
    expect(z.dot(want)).toBeCloseTo(1, 6)
  })

  it('keeps the last turn when the parent sits on the moon', () => {
    const o = new THREE.Object3D()
    const p = new THREE.Vector3(1, 2, 3)
    faceParent(o, p, new THREE.Vector3(5, 2, 3))
    const before = o.quaternion.clone()
    faceParent(o, p, p.clone())
    expect(o.quaternion.equals(before)).toBe(true)
  })

  it('keeps the last turn when the parent has no position', () => {
    const o = new THREE.Object3D()
    const p = new THREE.Vector3(0, 0, 0)
    faceParent(o, p, new THREE.Vector3(0, 0, -4))
    const before = o.quaternion.clone()
    faceParent(o, p, undefined)
    expect(o.quaternion.equals(before)).toBe(true)
  })
})
