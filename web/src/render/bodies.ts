// Draw positions for all bodies, and grey placeholder spheres for the bodies that keep() picks.
import * as THREE from 'three'
import { C } from '../../../plugin/sim/constants'
import { wobbleOffset, type Body, type Tree, type World } from '../../../plugin/sim/system'
import { R } from './constants'
import { fadeScale } from './status'

/** The sun is the body with no parent row. */
export const isSunBody = (b: Body): boolean => b.row.parentId === null

/**
 * The render position of each body: its subtree barycenter plus the render-only wobble.
 * Compute it once per frame, and use it for meshes, picking and the camera.
 */
export function drawPositions(w: World, t: Tree): Map<string, THREE.Vector3> {
  const out = new Map<string, THREE.Vector3>()
  for (const b of w.bodies.values()) {
    const o = wobbleOffset(w, b.id, C.WOBBLE_GAIN, t)
    out.set(b.id, new THREE.Vector3(b.bary[0] + o[0], b.bary[1] + o[1], b.bary[2] + o[2]))
  }
  return out
}

/** The parts of the stage that views use. */
export type ViewStage = { scene: THREE.Scene; pickables: Map<string, THREE.Object3D> }

type BodyView = { mesh: THREE.Mesh; dispose(): void }

export type BodiesView = {
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>): void
  dispose(): void
}

/** keep picks the bodies that get a grey sphere. The sun never gets one. */
export function createBodies(stage: ViewStage, keep: (b: Body) => boolean = () => true): BodiesView {
  const geo = new THREE.SphereGeometry(1, 48, 32)
  const mat = new THREE.MeshStandardMaterial({ color: R.GREY, roughness: 0.9, metalness: 0 })
  const views = new Map<string, BodyView>()

  const make = (id: string): BodyView => {
    const mesh = new THREE.Mesh(geo, mat)
    mesh.userData.bodyId = id
    stage.scene.add(mesh)
    stage.pickables.set(id, mesh)
    return {
      mesh,
      dispose() {
        mesh.removeFromParent()
        if (stage.pickables.get(id) === mesh) stage.pickables.delete(id)
      },
    }
  }

  return {
    sync(w, pos) {
      for (const [id, v] of views) {
        const b = w.bodies.get(id)
        if (!b || b.phase === 'gone' || !keep(b)) {
          v.dispose()
          views.delete(id)
        }
      }
      for (const b of w.bodies.values()) {
        if (isSunBody(b) || b.phase === 'gone' || !keep(b)) continue
        let v = views.get(b.id)
        if (!v) {
          v = make(b.id)
          views.set(b.id, v)
        }
        const p = pos.get(b.id)
        v.mesh.visible = b.r.x > 0 && p !== undefined
        if (!v.mesh.visible) continue
        v.mesh.position.copy(p!)
        v.mesh.scale.setScalar(b.r.x * fadeScale(b))
      }
    },
    dispose() {
      for (const v of views.values()) v.dispose()
      views.clear()
      geo.dispose()
      mat.dispose()
    },
  }
}
