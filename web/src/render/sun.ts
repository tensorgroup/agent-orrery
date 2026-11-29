// The sun: a granulated HDR surface, a corona billboard and a white point light.
import * as THREE from 'three'
import type { AgentRow } from '../../../plugin/contract/snapshot'
import { mulberry32 } from '../../../plugin/sim/hash'
import { R } from './constants'
import noise from './glsl/noise.glsl?raw'
import sunFrag from './glsl/sun.frag.glsl?raw'

const sunVert = /* glsl */ `
  varying vec3 vPos;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vPos = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalMatrix * normal;
    vView = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`

const coronaVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

// The corona: a glow that falls off outside the disk, with slow soft rays.
// Flares: a few seeded prominence loops at the limb. Each is an arch with noise filaments
// that pulses slowly. Their HDR peak can pass the bloom threshold.
const coronaFrag = /* glsl */ `
  #define FLARES ${R.FLARES}
  uniform float uTime;
  uniform float uScale;
  uniform float uFlareGlow;
  uniform vec4 uFlares[FLARES]; // angle, height, width (sun radii and rad), phase
  varying vec2 vUv;
  void main() {
    float r = length(vUv) * uScale;
    if (r < 0.98) discard;
    float a = atan(vUv.y, vUv.x);
    float rays = 0.85 + 0.15 * sin(a * 5.0 + uTime * 0.2) * sin(a * 3.0 - uTime * 0.13);
    float fall = pow(1.0 / r, 3.0) * rays;
    float edge = 1.0 - smoothstep(0.6 * uScale, uScale, r);
    vec3 col = vec3(1.0, 0.78, 0.55) * 0.6 * fall * edge;

    float h = r - 1.0;
    if (h < 0.7) {
      float f = 0.0;
      for (int i = 0; i < FLARES; i++) {
        vec4 fl = uFlares[i];
        float da = mod(a - fl.x - uTime * 0.01 + 3.14159265, 6.2831853) - 3.14159265;
        // An arch: a thin ring in (angle / width, height / height) space, above the limb.
        float q = length(vec2(da / fl.z, h / fl.y));
        float u = (q - 1.0) * 4.0; // can be negative, so square it with a product, not pow
        float arch = exp(-u * u) * (1.0 - 0.5 * smoothstep(0.0, fl.y, h));
        float threads = 0.6 + 0.4 * snoise(vec3(da * 9.0, h * 8.0, uTime * 0.3 + fl.w));
        float pulse = 0.65 + 0.35 * sin(uTime * 0.25 + fl.w * 6.0);
        f += arch * threads * pulse * smoothstep(0.0, 0.03, h);
      }
      col += vec3(1.0, 0.42, 0.18) * uFlareGlow * f;
    }
    gl_FragColor = vec4(col, 1.0);
  }
`

/** Seeded flare shapes: angle, height, width, phase. */
function flareParams(): THREE.Vector4[] {
  const rnd = mulberry32(R.FLARE_SEED)
  return Array.from({ length: R.FLARES }, () => {
    const angle = rnd() * Math.PI * 2
    const height = 0.08 + 0.17 * rnd()
    const width = 0.05 + 0.08 * rnd()
    return new THREE.Vector4(angle, height, width, rnd() * 10)
  })
}

export type SunView = {
  object: THREE.Group
  /** The surface mesh. Picking uses it. */
  surface: THREE.Mesh
  /** The row is for status looks later. Radius 0 hides the sun. */
  update(row: AgentRow | null, radius: number, t: number): void
  dispose(): void
}

export function createSun(): SunView {
  const group = new THREE.Group()
  group.name = 'sun'

  const geo = new THREE.SphereGeometry(1, 96, 64)
  const mat = new THREE.ShaderMaterial({
    vertexShader: sunVert,
    fragmentShader: noise + sunFrag,
    uniforms: { uTime: { value: 0 }, uGlow: { value: R.SUN_GLOW } },
  })
  const surface = new THREE.Mesh(geo, mat)
  group.add(surface)

  const plane = new THREE.PlaneGeometry(2, 2)
  const coronaMat = new THREE.ShaderMaterial({
    vertexShader: coronaVert,
    fragmentShader: noise + coronaFrag,
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: R.CORONA_SCALE },
      uFlareGlow: { value: R.FLARE_GLOW },
      uFlares: { value: flareParams() },
    },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  })
  const corona = new THREE.Mesh(plane, coronaMat)
  // A billboard: it always faces the camera.
  corona.onBeforeRender = (_r, _s, camera) => {
    corona.quaternion.copy(camera.quaternion)
    corona.updateMatrixWorld()
  }
  group.add(corona)

  // White light, so the colors of other bodies stay true. No falloff with distance.
  const light = new THREE.PointLight(0xffffff, R.SUN_LIGHT, 0, 0)
  group.add(light)

  return {
    object: group,
    surface,
    update(_row, radius, t) {
      const on = radius > 0
      surface.visible = on
      corona.visible = on
      light.visible = on
      if (!on) return
      surface.scale.setScalar(radius)
      corona.scale.setScalar(radius * R.CORONA_SCALE)
      mat.uniforms.uTime!.value = t
      coronaMat.uniforms.uTime!.value = t
    },
    dispose() {
      group.removeFromParent()
      geo.dispose()
      mat.dispose()
      plane.dispose()
      coronaMat.dispose()
      light.dispose()
    },
  }
}
