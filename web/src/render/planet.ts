// Planets: a baked family surface, a cloud sphere with weather by effort, an atmosphere rim,
// and analytic eclipse shadows from the occluders.
import * as THREE from 'three'
import { hash01 } from '../../../plugin/sim/hash'
import type { Body, World } from '../../../plugin/sim/system'
import { bakeSurface, type Bake } from './bake'
import type { BakeQueue } from './bake-queue'
import { isSunBody, type ViewStage } from './bodies'
import { R } from './constants'
import { pickOccluders } from './eclipse'
import atmosphereFrag from './glsl/atmosphere.frag.glsl?raw'
import cloudsFrag from './glsl/clouds.frag.glsl?raw'
import eclipse from './glsl/eclipse.glsl?raw'
import noise from './glsl/noise.glsl?raw'
import surfaceFrag from './glsl/planet-surface.frag.glsl?raw'
import { fadeScale, statusLook, type FlashPolicy } from './status'
import { PLANET_PRESETS, WEATHER, effortLevel, familyOf, octavesFor, type Family } from './presets'

/** The bake vertex shader: the box position is the direction. */
export const bakeVert = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

/** The body vertex shader: object position, world position and world normal. */
export const bodyVert = /* glsl */ `
  varying vec3 vObj;
  varying vec3 vWorld;
  varying vec3 vNormal;
  void main() {
    vObj = position;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`

// The lit surface: the baked albedo, a soft terminator, specular on the mask, the eclipse
// shadow, and the glow of crystal faults. The color stays at or below 1, so it never blooms.
const litFrag = /* glsl */ `
  uniform samplerCube uSurf;
  uniform float uSpec;
  uniform vec3 uGlow;
  uniform float uAmbient;
  uniform float uTime;
  uniform float uDim;
  varying vec3 vObj;
  varying vec3 vWorld;
  varying vec3 vNormal;
  void main() {
    vec4 s = textureCube(uSurf, normalize(vObj));
    vec3 albedo = s.rgb * s.rgb; // the bake stores sqrt(albedo)
    float mask = s.a;
    vec3 n = normalize(vNormal);
    vec3 toSun = uSun.xyz - vWorld;
    vec3 L = toSun / max(length(toSun), 1e-6);
    vec3 toEye = cameraPosition - vWorld;
    vec3 V = toEye / max(length(toEye), 1e-6);
    float ndl = dot(n, L);
    float diff = clamp(ndl, 0.0, 1.0) * 0.92 + 0.08 * smoothstep(-0.12, 0.2, ndl);
    float sh = shadowFactor(vWorld);
    vec3 h = L + V; // 0 when the eye is opposite the sun, so guard the length
    vec3 H = h / max(length(h), 1e-6);
    float spec = pow(max(dot(n, H), 0.0), 48.0) * uSpec * mask * smoothstep(0.0, 0.1, ndl);
    vec3 col = albedo * (diff * sh + uAmbient) + vec3(spec * sh);
    float night = 1.0 - smoothstep(-0.15, 0.2, ndl * sh);
    float pulse = 0.85 + 0.15 * sin(uTime * 0.8);
    col += uGlow * mask * (0.3 + 0.7 * night) * pulse;
    gl_FragColor = vec4(clamp(col * uDim, 0.0, 1.0), 1.0);
  }
`

/** A sphere in world space: the drawn center and the radius. */
export type Sphere = { p: THREE.Vector3; r: number }

/** The parts of the stage that planets use. */
export type PlanetStage = ViewStage & { renderer: THREE.WebGLRenderer; camera: THREE.PerspectiveCamera }

type Kit = {
  geo: THREE.SphereGeometry
  bakeMat: THREE.ShaderMaterial
  lit: THREE.ShaderMaterial
  clouds: THREE.ShaderMaterial
  atmo: THREE.ShaderMaterial
  /** The sun, shared by all planet materials: xyz drawn center, w radius. */
  sun: { value: THREE.Vector4 }
}

const kits = new WeakMap<THREE.WebGLRenderer, Kit>()

/** The eclipse uniforms of glsl/eclipse.glsl. */
export const shadowUniforms = () => ({
  uOcc: { value: Array.from({ length: R.MAX_OCCLUDERS }, () => new THREE.Vector4()) },
  uOccN: { value: 0 },
  uSun: { value: new THREE.Vector4() },
})

function makeKit(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Kit {
  const [ws, hs] = R.PLANET_SEGMENTS
  const geo = new THREE.SphereGeometry(1, ws, hs)
  const bakeMat = new THREE.ShaderMaterial({
    vertexShader: bakeVert,
    fragmentShader: noise + surfaceFrag,
    uniforms: {
      uKind: { value: 0 },
      uColA: { value: new THREE.Color() },
      uColB: { value: new THREE.Color() },
      uColC: { value: new THREE.Color() },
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
      uSpec: { value: 0 },
      uGlow: { value: new THREE.Color(0, 0, 0) },
      uAmbient: { value: R.PLANET_AMBIENT },
      uTime: { value: 0 },
      uDim: { value: 1 },
    },
    toneMapped: false,
  })
  const shell = { transparent: true, depthWrite: false, blending: THREE.NormalBlending, toneMapped: false }
  const clouds = new THREE.ShaderMaterial({
    vertexShader: bodyVert,
    fragmentShader: noise + eclipse + cloudsFrag,
    uniforms: {
      ...shadowUniforms(),
      uTime: { value: 0 },
      uSeed: { value: 0 },
      uOct: { value: 6 },
      uCoverage: { value: 0.4 },
      uFlow: { value: 0 },
      uCyclones: { value: 0 },
      uCyc: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
      uBolt: { value: new THREE.Vector4() },
      uAmbient: { value: R.PLANET_AMBIENT },
      uDim: { value: 1 },
    },
    ...shell,
  })
  const atmo = new THREE.ShaderMaterial({
    vertexShader: bodyVert,
    fragmentShader: noise + eclipse + atmosphereFrag,
    uniforms: {
      ...shadowUniforms(),
      uTime: { value: 0 },
      uRim: { value: new THREE.Color() },
      uAurora: { value: 0 },
      uDim: { value: 1 },
    },
    ...shell,
  })

  // Compile all planet programs at load. The program key holds the output color space and
  // the light count. So bind a linear float target, as the composer and the bake use, and
  // take the lights of the real scene. The bake scene has no lights.
  const bakeScene = new THREE.Scene()
  const box = new THREE.BoxGeometry(2, 2, 2)
  bakeScene.add(new THREE.Mesh(box, bakeMat))
  const bodyScene = new THREE.Scene()
  for (const m of [lit, clouds, atmo]) bodyScene.add(new THREE.Mesh(geo, m))
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })
  const prev = renderer.getRenderTarget()
  const cam = new THREE.PerspectiveCamera()
  renderer.setRenderTarget(rt)
  renderer.compile(bakeScene, cam)
  renderer.compile(bodyScene, cam, scene)
  renderer.setRenderTarget(prev)
  rt.dispose()
  box.dispose()

  return { geo, bakeMat, lit, clouds, atmo, sun: { value: new THREE.Vector4() } }
}

/**
 * The shared planet resources for a renderer. The first call compiles the programs with the
 * lights of this scene, so add the lights first.
 */
export function planetKit(renderer: THREE.WebGLRenderer, scene: THREE.Scene): Kit {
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
  for (const m of [kit.bakeMat, kit.lit, kit.clouds, kit.atmo]) m.dispose()
  kit.geo.dispose()
  kits.delete(renderer)
}

export type PlanetView = {
  family: Family
  object: THREE.Group
  /** t in seconds. occluders: drawn spheres, nearest first, at most 4. */
  update(body: Body, t: number, occluders: readonly Sphere[], pixelRadius: number): void
  dispose(): void
}

/** A clone of a template material. The clone shares the sun uniform of the kit. */
function cloneFor<T extends THREE.ShaderMaterial>(tpl: T, kit: Kit): T {
  const m = tpl.clone() as T
  m.uniforms.uSun = kit.sun
  return m
}

const tmp = new THREE.Vector3()
const inv = new THREE.Matrix4()

export function createPlanet(stage: PlanetStage, body: Body, policy: FlashPolicy): PlanetView {
  const kit = planetKit(stage.renderer, stage.scene)
  const family = familyOf(body.row.model)
  const pre = PLANET_PRESETS[family]
  const seed = hash01(body.id, 'surface') * 100

  const bu = kit.bakeMat.uniforms
  bu.uKind!.value = pre.kind
  ;(bu.uColA!.value as THREE.Color).setRGB(...pre.colA)
  ;(bu.uColB!.value as THREE.Color).setRGB(...pre.colB)
  ;(bu.uColC!.value as THREE.Color).setRGB(...pre.colC)
  bu.uSeed!.value = seed
  const bake: Bake = bakeSurface(stage.renderer, kit.bakeMat, R.PLANET_BAKE_SIZE)

  const lit = cloneFor(kit.lit, kit)
  lit.uniforms.uSurf!.value = bake.texture
  lit.uniforms.uSpec!.value = pre.spec
  ;(lit.uniforms.uGlow!.value as THREE.Color).setRGB(...pre.glow)
  const clouds = cloneFor(kit.clouds, kit)
  clouds.uniforms.uSeed!.value = seed * 0.37
  const atmo = cloneFor(kit.atmo, kit)
  ;(atmo.uniforms.uRim!.value as THREE.Color).setRGB(...pre.rim)
  // The three materials share one set of occluder uniforms.
  clouds.uniforms.uOcc = atmo.uniforms.uOcc = lit.uniforms.uOcc!
  clouds.uniforms.uOccN = atmo.uniforms.uOccN = lit.uniforms.uOccN!
  const occ = lit.uniforms.uOcc!.value as THREE.Vector4[]

  // Seeded cyclone centers in the cloud frame. The twist turns the other way in the south.
  const cyc = clouds.uniforms.uCyc!.value as THREE.Vector4[]
  const [tw0, tw1] = R.CYCLONE_TWIST
  cyc.forEach((c, i) => {
    const y = (hash01(body.id, `cyc-y${i}`) * 2 - 1) * 0.7
    const a = hash01(body.id, `cyc-a${i}`) * Math.PI * 2
    const s = Math.sqrt(1 - y * y)
    const twist = (tw0 + (tw1 - tw0) * hash01(body.id, `cyc-t${i}`)) * (y >= 0 ? 1 : -1)
    c.set(s * Math.cos(a), y, s * Math.sin(a), twist)
  })
  const bolt = clouds.uniforms.uBolt!.value as THREE.Vector4
  // The status look eases in. The cloud clock runs at the cloud speed, so a change never jumps.
  let dim = 0
  let speed = 1
  let cloudT = 0
  let lastT = Number.NaN
  let boltSlot = Number.NaN
  let boltOn = false

  const object = new THREE.Group()
  object.name = `planet ${body.id}`
  object.visible = false // sync shows it at its drawn position
  const tilt = new THREE.Group()
  const spin = new THREE.Group()
  const surface = new THREE.Mesh(kit.geo, lit)
  surface.userData.bodyId = body.id
  const cloudMesh = new THREE.Mesh(kit.geo, clouds)
  cloudMesh.scale.setScalar(R.CLOUD_SCALE)
  const atmoMesh = new THREE.Mesh(kit.geo, atmo)
  atmoMesh.scale.setScalar(R.ATMO_SCALE)
  // Fixed draw order for the concentric shells: surface, clouds, then the rim.
  cloudMesh.renderOrder = 1
  atmoMesh.renderOrder = 2
  spin.add(surface, cloudMesh)
  tilt.add(spin, atmoMesh) // the rim does not spin, so the auroras stay at the poles
  object.add(tilt)
  stage.scene.add(object)
  stage.pickables.set(body.id, surface)

  return {
    family,
    object,
    update(b, t, occluders, pixelRadius) {
      tilt.rotation.z = b.el.tilt
      spin.rotation.y = b.spinAngle
      const n = Math.min(occluders.length, R.MAX_OCCLUDERS)
      for (let i = 0; i < n; i++) occ[i]!.set(occluders[i]!.p.x, occluders[i]!.p.y, occluders[i]!.p.z, occluders[i]!.r)
      lit.uniforms.uOccN!.value = n

      const w = WEATHER[effortLevel(b.row.effort)]
      const cu = clouds.uniforms
      const first = Number.isNaN(lastT)
      const dt = first ? 0 : Math.min(Math.max(t - lastT, 0), 0.25)
      lastT = t
      const look = statusLook(b.row.status)
      const ease = 1 - Math.exp(-4 * dt)
      if (first) {
        // The first update starts at the target, so a waiting body never flashes bright.
        dim = look.dim
        speed = look.cloudSpeed
      } else {
        dim += (look.dim - dim) * ease
        speed += (look.cloudSpeed - speed) * ease
      }
      cloudT += dt * speed
      // Waiting and idle dim the surface, the clouds and the rim together.
      lit.uniforms.uDim!.value = cu.uDim!.value = atmo.uniforms.uDim!.value = 1 - dim
      cu.uTime!.value = cloudT
      cu.uOct!.value = octavesFor(pixelRadius)
      cu.uCoverage!.value = w.coverage
      cu.uFlow!.value = w.flowSpeed
      cu.uCyclones!.value = w.cyclones
      // The auroras and the lightning run on the cloud clock, so they slow down with the clouds.
      atmo.uniforms.uTime!.value = cloudT
      atmo.uniforms.uAurora!.value = w.aurora ? 1 : 0
      lit.uniforms.uTime!.value = t

      // Lightning: one flash slot each 1 / LIGHTNING_RATE s, so flashes stay under 3 a second.
      // A flash falls on the night side. No flashes with reduced motion.
      bolt.w = 0
      // The scene-wide gate also counts the done and failed bursts, so the total stays at 3 a second.
      // The gate is asked once for each slot. Lightning keeps one slot free for those bursts.
      if (w.lightning && policy.flashes) {
        const slot = Math.floor(cloudT * R.LIGHTNING_RATE)
        if (slot !== boltSlot) {
          boltSlot = slot
          boltOn = hash01(b.id, `bolt${slot}`) < R.LIGHTNING_CHANCE && policy.gate.allow(performance.now(), 1)
        }
        if (boltOn) {
          const f = 1 - (cloudT * R.LIGHTNING_RATE - slot)
          object.updateMatrixWorld(true)
          const sun = kit.sun.value
          // The direction away from the sun, in the cloud frame.
          tmp.set(object.position.x - sun.x, object.position.y - sun.y, object.position.z - sun.z)
          tmp.transformDirection(inv.copy(spin.matrixWorld).invert())
          tmp.x += (hash01(b.id, `bx${slot}`) * 2 - 1) * 0.5
          tmp.y += (hash01(b.id, `by${slot}`) * 2 - 1) * 0.5
          tmp.z += (hash01(b.id, `bz${slot}`) * 2 - 1) * 0.5
          tmp.normalize()
          bolt.set(tmp.x, tmp.y, tmp.z, f)
        }
      }
    },
    dispose() {
      object.removeFromParent()
      if (stage.pickables.get(body.id) === surface) stage.pickables.delete(body.id)
      bake.dispose()
      lit.dispose()
      clouds.dispose()
      atmo.dispose()
    },
  }
}

export type PlanetsView = {
  sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>): void
  /** True when the body has a planet view. A body with no view yet shows a grey sphere. */
  has(id: string): boolean
  dispose(): void
}

/** Set the shared sun uniform: xyz drawn center, w radius. No sun gives radius 0. */
export function setSunUniform(sun: { value: THREE.Vector4 }, w: World, pos: ReadonlyMap<string, THREE.Vector3>): void {
  let r = 0
  let x = 0, y = 0, z = 0
  for (const b of w.bodies.values()) {
    if (!isSunBody(b) || b.phase === 'gone') continue
    r = b.r.x
    const p = pos.get(b.id)
    if (p) ({ x, y, z } = p)
  }
  sun.value.set(x, y, z, r)
}

/** The drawn occluder spheres of a body, nearest first, at most MAX_OCCLUDERS. */
export function drawnOccluders(w: World, id: string, pos: ReadonlyMap<string, THREE.Vector3>): Sphere[] {
  const occ: Sphere[] = []
  for (const o of pickOccluders(w, id, R.MAX_OCCLUDERS)) {
    const op = pos.get(o.id)
    if (op) occ.push({ p: op, r: o.r.x })
  }
  return occ
}

/**
 * The radius on screen, in CSS pixels, of a sphere at p with radius r. The detail thresholds
 * are in CSS pixels, so take the drawing-buffer height over the pixel ratio.
 */
export function pixelRadius(stage: PlanetStage, p: THREE.Vector3, r: number): number {
  const cam = stage.camera
  const ratio = stage.renderer.getPixelRatio()
  const halfH = stage.renderer.domElement.height / (ratio > 0 ? ratio : 1) / 2
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))
  const dist = Math.max(cam.position.distanceTo(p), 1e-6)
  return (r / (dist * tanHalf)) * halfH
}

/** A body is a planet when it is at level 1. Moons (level 2 and more) are not planets. */
export const isPlanetBody = (b: Body): boolean => b.level === 1 && !isSunBody(b)

/**
 * All planets. Call it at load, after the sun light is in the scene: it compiles the planet programs.
 * A new planet waits in the bake queue. Until its bake runs, it has no view.
 */
export function createPlanets(stage: PlanetStage, bakes: BakeQueue, policy: FlashPolicy): PlanetsView {
  planetKit(stage.renderer, stage.scene)
  const views = new Map<string, PlanetView>()
  const key = (id: string) => `planet ${id}`
  const live = (b: Body): boolean => b.phase !== 'gone' && isPlanetBody(b)
  const wanted = (b: Body | undefined): b is Body => b !== undefined && live(b)

  return {
    sync(w, pos) {
      for (const [id, v] of views) {
        const b = w.bodies.get(id)
        // A gone body, a body that is no longer a planet, or a new family: drop the view.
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
            if (wanted(now) && !views.has(id)) views.set(id, createPlanet(stage, now, policy))
          })
          continue
        }
        const p = pos.get(b.id)
        v.object.visible = b.r.x > 0 && p !== undefined
        if (!v.object.visible) continue
        v.object.position.copy(p!)
        v.object.scale.setScalar(b.r.x * fadeScale(b))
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
