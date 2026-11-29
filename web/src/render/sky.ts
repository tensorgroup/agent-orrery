// The background: seeded stars and a faint nebula. The nebula is baked once into a cube target.
// Both draw at infinite distance, so they do not depend on the far plane or the camera position.
import * as THREE from 'three'
import { mulberry32 } from '../../../plugin/sim/hash'
import { R } from './constants'
import noise from './glsl/noise.glsl?raw'
import skyFrag from './glsl/sky.frag.glsl?raw'

// A direction at infinity: w = 0 in view space, then depth 1.
const AT_INFINITY = /* glsl */ `
  vec4 atInfinity(vec3 dir) {
    vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * dir, 0.0);
    p.z = p.w;
    return p;
  }
`

const bakeVert = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const nebulaVert = /* glsl */ `
  varying vec3 vDir;
  ${AT_INFINITY}
  void main() {
    vDir = position;
    gl_Position = atInfinity(position);
  }
`

const nebulaFrag = /* glsl */ `
  uniform samplerCube uSky;
  varying vec3 vDir;
  void main() {
    gl_FragColor = vec4(textureCube(uSky, normalize(vDir)).rgb, 1.0);
  }
`

const starVert = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  uniform float uPx;
  varying vec3 vColor;
  ${AT_INFINITY}
  void main() {
    vColor = aColor;
    gl_PointSize = aSize * uPx;
    gl_Position = atInfinity(position);
  }
`

const starFrag = /* glsl */ `
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = 1.0 - smoothstep(0.3, 1.0, d);
    gl_FragColor = vec4(vColor * a, 1.0);
  }
`

function bakeNebula(renderer: THREE.WebGLRenderer): THREE.WebGLCubeRenderTarget {
  const target = new THREE.WebGLCubeRenderTarget(R.SKY_CUBE_SIZE, { type: THREE.HalfFloatType })
  const scene = new THREE.Scene()
  const geo = new THREE.BoxGeometry(2, 2, 2)
  const mat = new THREE.ShaderMaterial({ vertexShader: bakeVert, fragmentShader: noise + skyFrag, side: THREE.BackSide })
  scene.add(new THREE.Mesh(geo, mat))
  new THREE.CubeCamera(0.1, 10, target).update(renderer, scene)
  geo.dispose()
  mat.dispose()
  return target
}

function makeStars(): THREE.BufferGeometry {
  const rnd = mulberry32(R.STAR_SEED)
  const pos = new Float32Array(R.STARS * 3)
  const size = new Float32Array(R.STARS)
  const color = new Float32Array(R.STARS * 3)
  const warm = new THREE.Color(1.0, 0.78, 0.6)
  const cool = new THREE.Color(0.7, 0.8, 1.0)
  const c = new THREE.Color()
  for (let i = 0; i < R.STARS; i++) {
    // A uniform direction on the sphere.
    const z = 2 * rnd() - 1
    const phi = 2 * Math.PI * rnd()
    const s = Math.sqrt(1 - z * z)
    pos.set([s * Math.cos(phi), z, s * Math.sin(phi)], i * 3)
    // Most stars are faint. Brightness stays under 1, below the bloom threshold.
    const b = 0.08 + 0.8 * rnd() ** 5
    size[i] = 1.2 + 2.2 * b
    c.copy(cool).lerp(warm, rnd()).multiplyScalar(b)
    color.set([c.r, c.g, c.b], i * 3)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
  geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3))
  return geo
}

export type SkyView = { object: THREE.Object3D; dispose(): void }

export function createSky(renderer: THREE.WebGLRenderer): SkyView {
  const cube = bakeNebula(renderer)
  const group = new THREE.Group()
  group.name = 'sky'

  const boxGeo = new THREE.BoxGeometry(2, 2, 2)
  const boxMat = new THREE.ShaderMaterial({
    vertexShader: nebulaVert,
    fragmentShader: nebulaFrag,
    uniforms: { uSky: { value: cube.texture } },
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
  })
  const nebula = new THREE.Mesh(boxGeo, boxMat)

  const starGeo = makeStars()
  const starMat = new THREE.ShaderMaterial({
    vertexShader: starVert,
    fragmentShader: starFrag,
    uniforms: { uPx: { value: renderer.getPixelRatio() } },
    // Opaque, so it draws before the bodies (renderOrder) and they cover it. Blending is additive.
    blending: THREE.AdditiveBlending,
    transparent: false,
    depthTest: false,
    depthWrite: false,
  })
  const stars = new THREE.Points(starGeo, starMat)
  // Point size follows the pixel ratio, which can change at run time.
  stars.onBeforeRender = (r) => {
    starMat.uniforms.uPx!.value = r.getPixelRatio()
  }

  for (const [o, order] of [
    [nebula, -2],
    [stars, -1],
  ] as const) {
    o.frustumCulled = false
    o.renderOrder = order
    group.add(o)
  }

  return {
    object: group,
    dispose() {
      group.removeFromParent()
      boxGeo.dispose()
      boxMat.dispose()
      starGeo.dispose()
      starMat.dispose()
      cube.dispose()
    },
  }
}
