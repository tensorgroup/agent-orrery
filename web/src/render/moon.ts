// Moons: a baked terrain with craters and rilles, bump lighting from the baked height,
// short horizon shadows near the terminator, eclipse shadows and tidal lock.
import * as THREE from 'three'
import { hash01 } from '../../../plugin/sim/hash'
import type { Body, World } from '../../../plugin/sim/system'
import { bakeSurface, type Bake } from './bake'
import type { BakeQueue } from './bake-queue'
import { isSunBody } from './bodies'
import { R } from './constants'
import eclipse from './glsl/eclipse.glsl?raw'
import surfaceFrag from './glsl/moon-surface.frag.glsl?raw'
import noise from './glsl/noise.glsl?raw'
import {
  bakeVert,
  bodyVert,
  drawnOccluders,
  pixelRadius,
  planetKit,
  setSunUniform,
  shadowUniforms,
  type PlanetStage,
  type Sphere,
} from './planet'
import { fadeScale, statusLook } from './status'
import { MOON_PRESETS, familyOf, type Family } from './presets'

// The lit moon. The baked alpha is the height. Central differences of the height along two
// tangents tilt the normal. A short march toward the sun over the height field gives hard
// shadows in the crater floors near the terminator. The color stays at or below 1.
const litFrag = /* glsl */ `
  #define MOON_EPS 0.009
  #define MOON_STEPS 12
  uniform samplerCube uSurf;
  uniform mat3 uRot;
  uniform float uRelief;
  uniform float uSpec;
  uniform float uAmbient;
  uniform float uDim;
  uniform int uMarch;
  varying vec3 vObj;
  varying vec3 vWorld;
  varying vec3 vNormal;

  float heightAt(vec3 d) { return textureCube(uSurf, d).a; }

  vec3 unit(vec3 v) { return v / max(length(v), 1e-6); }

  void main() {
    vec3 d = unit(vObj);
    vec4 s = textureCube(uSurf, d);
    vec3 albedo = s.rgb;

    // A tangent basis. Change the up axis near the poles, so the cross product is not 0.
    vec3 up = abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 tx = unit(cross(up, d));
    vec3 ty = cross(d, tx);
    float hx = heightAt(unit(d + tx * MOON_EPS)) - heightAt(unit(d - tx * MOON_EPS));
    float hy = heightAt(unit(d + ty * MOON_EPS)) - heightAt(unit(d - ty * MOON_EPS));
    vec3 grad = (tx * hx + ty * hy) * (uRelief / (2.0 * MOON_EPS));
    vec3 nObj = unit(d - grad);

    vec3 toSun = uSun.xyz - vWorld;
    vec3 L = toSun / max(length(toSun), 1e-6);
    vec3 Lo = L * uRot; // the sun direction in the object frame (uRot is a rotation)
    float mu = dot(d, Lo); // the sun elevation on the smooth sphere
    float ndl = dot(nObj, Lo);
    // No bump light on the night side of the smooth sphere.
    float diff = max(ndl, 0.0) * smoothstep(-0.02, 0.04, mu);

    // Horizon shadow: does the height field rise above the ray to the sun?
    // The branch depends on a uniform only, so the texture reads keep their derivatives.
    float lit = 1.0;
    if (uMarch > 0) {
      vec3 lt = Lo - d * mu;
      float ll = length(lt);
      vec3 u = lt / max(ll, 1e-6);
      float tanE = mu / max(ll, 1e-3);
      float h0 = s.a * uRelief;
      float occ = 0.0;
      for (int i = 1; i <= MOON_STEPS; i++) {
        float fi = float(i);
        float st = 0.004 * fi * (1.0 + 0.25 * fi);
        float hq = heightAt(unit(d + u * st)) * uRelief;
        // The ray rises by its slope, and the sphere falls away under it by st^2 / 2.
        occ = max(occ, hq - (h0 + st * tanE + 0.5 * st * st));
      }
      lit = 1.0 - smoothstep(0.0, 0.004, occ);
    }

    float sh = shadowFactor(vWorld) * lit;
    vec3 n = uRot * nObj;
    vec3 toEye = cameraPosition - vWorld;
    vec3 V = toEye / max(length(toEye), 1e-6);
    vec3 H = unit(L + V); // 0 when the eye is opposite the sun, so unit() guards the length
    float spec = pow(max(dot(n, H), 0.0), 40.0) * uSpec * smoothstep(0.0, 0.1, diff);
    vec3 col = albedo * (diff * sh + uAmbient) + vec3(spec * sh);
    gl_FragColor = vec4(clamp(col * uDim, 0.0, 1.0), 1.0);
  }
`

type Kit = {
  geo: THREE.SphereGeometry
  bakeMat: THREE.ShaderMaterial
  lit: THREE.ShaderMaterial
}

const kits = new WeakMap<THREE.WebGLRenderer, Kit>()

function makeKit(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Kit {
  const [ws, hs] = R.MOON_SEGMENTS
  const geo = new THREE.SphereGeometry(1, ws, hs)
  const bakeMat = new THREE.ShaderMaterial({
    vertexShader: bakeVert,
    fragmentShader: noise + surfaceFrag,
    uniforms: {
      uColA: { value: new THREE.Color() },
      uColB: { value: new THREE.Color() },
      uColC: { value: new THREE.Color() },
      uPlains: { value: 0 },
      uCraters: { value: 0 },
      uRilles: { value: 0 },
      uSeed: { value: 0 },
    },
    side: THREE.BackSide,
    toneMapped: false,
  })
  const lit = new THREE.ShaderMaterial({
    vertexShader: bodyVert,
    fragmentShader: eclipse + litFrag,
    uniforms: {
      ...shadowUniforms(),
      uSurf: { value: null },
      uRot: { value: new THREE.Matrix3() },
      uRelief: { value: 1 },
      uSpec: { value: 0 },
      uAmbient: { value: R.PLANET_AMBIENT },
      uMarch: { value: 0 },
      uDim: { value: 1 },
    },
    toneMapped: false,
  })

  // Compile both programs at load, as planetKit does: a linear float target and the scene lights.
  const bakeScene = new THREE.Scene()
  const box = new THREE.BoxGeometry(2, 2, 2)
  bakeScene.add(new THREE.Mesh(box, bakeMat))
  const bodyScene = new THREE.Scene()
  bodyScene.add(new THREE.Mesh(geo, lit))
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })
  const prev = renderer.getRenderTarget()
  const cam = new THREE.PerspectiveCamera()
  renderer.setRenderTarget(rt)
  renderer.compile(bakeScene, cam)
  renderer.compile(bodyScene, cam, scene)
  renderer.setRenderTarget(prev)
  rt.dispose()
  box.dispose()
  return { geo, bakeMat, lit }
}

/** The shared moon resources for a renderer. The first call compiles the moon programs. */
function moonKit(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Kit {
  let kit = kits.get(renderer)
  if (!kit) {
    kit = makeKit(renderer, scene)
    kits.set(renderer, kit)
  }
  return kit
}

function disposeKit(renderer: THREE.WebGLRenderer): void {
  const kit = kits.get(renderer)
  if (!kit) return
  kit.bakeMat.dispose()
  kit.lit.dispose()
  kit.geo.dispose()
  kits.delete(renderer)
}

export type MoonView = {
  family: Family
  object: THREE.Mesh
  /**
   * Call it after the object has its position and orientation. t in seconds.
   * occluders: drawn spheres, nearest first, at most 4.
   */
  update(body: Body, t: number, occluders: readonly Sphere[], pixelRadius: number): void
  dispose(): void
}

const rot4 = new THREE.Matrix4()

export function createMoon(stage: PlanetStage, body: Body): MoonView {
  const kit = moonKit(stage.renderer, stage.scene)
  const family = familyOf(body.row.model)
  const pre = MOON_PRESETS[family]

  const bu = kit.bakeMat.uniforms
  ;(bu.uColA!.value as THREE.Color).setRGB(...pre.colA)
  ;(bu.uColB!.value as THREE.Color).setRGB(...pre.colB)
  ;(bu.uColC!.value as THREE.Color).setRGB(...pre.colC)
  bu.uPlains!.value = pre.plains
  bu.uCraters!.value = pre.craters
  bu.uRilles!.value = pre.rilles
  bu.uSeed!.value = hash01(body.id, 'terrain') * 100
  // Half float keeps the small height steps, so the bump light does not band.
  const bake: Bake = bakeSurface(stage.renderer, kit.bakeMat, R.MOON_BAKE_SIZE, THREE.HalfFloatType)

  const lit = kit.lit.clone()
  lit.uniforms.uSun = planetKit(stage.renderer, stage.scene).sun // one sun for planets and moons
  lit.uniforms.uSurf!.value = bake.texture
  lit.uniforms.uRelief!.value = pre.relief
  lit.uniforms.uSpec!.value = pre.spec
  const occ = lit.uniforms.uOcc!.value as THREE.Vector4[]
  const rot = lit.uniforms.uRot!.value as THREE.Matrix3
  let dim = 0
  let lastT = Number.NaN
  let lastT0 = Number.NaN // NaN until the first update

  const object = new THREE.Mesh(kit.geo, lit)
  object.name = `moon ${body.id}`
  object.userData.bodyId = body.id
  object.visible = false // sync shows it at its drawn position
  stage.scene.add(object)
  stage.pickables.set(body.id, object)

  return {
    family,
    object,
    update(b, t, occluders, px) {
      const dt = Number.isNaN(lastT) ? 0 : Math.min(Math.max(t - lastT, 0), 0.25)
      lastT = t
      const target = statusLook(b.row.status).dim
      if (Number.isNaN(lastT0)) dim = target
      else dim += (target - dim) * (1 - Math.exp(-4 * dt))
      lastT0 = t
      lit.uniforms.uDim!.value = 1 - dim
      rot.setFromMatrix4(rot4.makeRotationFromQuaternion(object.quaternion))
      const n = Math.min(occluders.length, R.MAX_OCCLUDERS)
      for (let i = 0; i < n; i++) occ[i]!.set(occluders[i]!.p.x, occluders[i]!.p.y, occluders[i]!.p.z, occluders[i]!.r)
      lit.uniforms.uOccN!.value = n
      // The horizon march is not visible on a small disk, so skip it there.
      lit.uniforms.uMarch!.value = px >= R.MOON_MARCH_MIN_PX ? 1 : 0
    },
    dispose() {
      object.removeFromParent()
      if (stage.pickables.get(body.id) === object) stage.pickables.delete(body.id)
      bake.dispose()
      lit.dispose()
    },
  }
}

/**
 * Tidal lock: turn +z of the moon at p to its parent at pp. The object must be a child of the
 * scene. Keep the last turn when the parent has no position or sits on the moon.
 */
export function faceParent(object: THREE.Object3D, p: THREE.Vector3, pp: THREE.Vector3 | undefined): void {
  if (!pp || pp.distanceToSquared(p) <= 1e-12) return
  object.position.copy(p)
  object.lookAt(pp)
}

export type MoonsView = {
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>): void
  /** True when the body has a moon view. A body with no view yet shows a grey sphere. */
  has(id: string): boolean
  dispose(): void
}

/** A body is a moon at level 2 and more. Moons of moons use the same view. */
export const isMoonBody = (b: Body): boolean => b.level >= 2 && !isSunBody(b)

/**
 * All moons. Call it at load, after the sun light is in the scene: it compiles the moon programs.
 * A new moon waits in the bake queue. Until its bake runs, it has no view.
 */
export function createMoons(stage: PlanetStage, bakes: BakeQueue): MoonsView {
  moonKit(stage.renderer, stage.scene)
  const views = new Map<string, MoonView>()
  const key = (id: string) => `moon ${id}`
  const live = (b: Body): boolean => b.phase !== 'gone' && isMoonBody(b)
  const wanted = (b: Body | undefined): b is Body => b !== undefined && live(b)

  return {
    sync(w, pos) {
      for (const [id, v] of views) {
        const b = w.bodies.get(id)
        // A gone body, a body that is no longer a moon, or a new family: drop the view.
        if (!wanted(b) || familyOf(b.row.model) !== v.family) {
          v.dispose()
          views.delete(id)
        }
      }
      setSunUniform(planetKit(stage.renderer, stage.scene).sun, w, pos)

      for (const b of w.bodies.values()) {
        if (!live(b)) {
          bakes.cancel(key(b.id))
          continue
        }
        const v = views.get(b.id)
        if (!v) {
          // The job reads the body again when it runs, so it bakes the family of that time.
          const id = b.id
          bakes.request(key(id), () => {
            const now = w.bodies.get(id)
            if (wanted(now) && !views.has(id)) views.set(id, createMoon(stage, now))
          })
          continue
        }
        const p = pos.get(b.id)
        v.object.visible = b.r.x > 0 && p !== undefined
        if (!v.object.visible) continue
        v.object.position.copy(p!)
        v.object.scale.setScalar(b.r.x * fadeScale(b))
        faceParent(v.object, p!, b.parentId === null ? undefined : pos.get(b.parentId))
        v.update(b, w.t, drawnOccluders(w, b.id, pos), pixelRadius(stage, p!, b.r.x))
      }
    },
    has: (id) => views.has(id),
    dispose() {
      for (const v of views.values()) v.dispose()
      views.clear()
      disposeKit(stage.renderer)
    },
  }
}
