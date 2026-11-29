// Click picking: a ray from the camera through the pointer, against the body spheres.
import * as THREE from 'three'
import type { World } from '../../../plugin/sim/system'

export type PickRaycaster = {
  setFromCamera(ndc: THREE.Vector2, camera: THREE.Camera): void
  intersectObjects(objects: THREE.Object3D[], recursive?: boolean): { distance: number; object: THREE.Object3D }[]
}

/** The parts of the stage that picking reads. Each pickable has userData.bodyId. */
export type PickStage = {
  camera: THREE.Camera
  raycaster: PickRaycaster
  pickables: ReadonlyMap<string, THREE.Object3D>
}

const ndc = new THREE.Vector2()

/**
 * The id of the nearest body under the pointer, or null.
 * x and y are normalized device coordinates (−1 to 1, y up).
 */
export function pickBody(stage: PickStage, world: World, x: number, y: number): string | null {
  ndc.set(x, y)
  stage.raycaster.setFromCamera(ndc, stage.camera)
  const objects = [...stage.pickables.values()].filter((o) => o.visible)
  let best: string | null = null
  let bestD = Infinity
  for (const hit of stage.raycaster.intersectObjects(objects, false)) {
    const id = hit.object.userData.bodyId
    if (typeof id !== 'string' || !hit.object.visible || !world.bodies.has(id)) continue
    if (hit.distance < bestD) {
      bestD = hit.distance
      best = id
    }
  }
  return best
}
