// The stage: renderer, scene, camera, controls and post processing.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { R } from './constants'
import { createDragTracker } from './drag'

/** Where a body draws this frame, and its radius. */
export type Locate = (id: string) => { p: THREE.Vector3; r: number } | null

export type Stage = {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  composer: EffectComposer
  bloom: UnrealBloomPass
  css2d: CSS2DRenderer
  raycaster: THREE.Raycaster
  /** Objects that picking tests, by body id. Views add and remove their own. */
  pickables: Map<string, THREE.Object3D>
  resize(): void
  setPixelRatio(ratio: number): void
  /** Fit the view to a sphere of this radius at the origin, until the user moves the controls. */
  fitTo(radius: number): void
  /** Start to fit again (the "Fit" button). This also stops follow. */
  fit(): void
  /** Keep the controls target on this body. null returns to fit. */
  follow(id: string | null): void
  followed(): string | null
  /** false: follow and fit jump to their place and do not fly. For reduced motion. */
  setCameraFly(fly: boolean): void
  /** Move the camera for this frame. onFollowEnd runs when a followed body ends or is lost. */
  update(dt: number, locate: Locate, onFollowEnd?: () => void): void
  render(): void
  dispose(): void
}

export function createStage(canvas: HTMLCanvasElement): Stage {
  const host = canvas.parentElement ?? document.body
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, R.PIXEL_RATIO_MAX))

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x000000)
  scene.add(new THREE.AmbientLight(0xffffff, R.AMBIENT))

  const camera = new THREE.PerspectiveCamera(R.FOV_DEG, 1, 0.01, R.FIT_MIN_RADIUS * R.FAR_PER_FIT)
  const dir = new THREE.Vector3(0, Math.sin(R.FIT_ELEVATION), Math.cos(R.FIT_ELEVATION))
  camera.position.copy(dir).multiplyScalar(R.FIT_MIN_RADIUS * 3)

  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.enablePan = false

  // MSAA in a half-float target keeps HDR values for the bloom pass.
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: R.MSAA_SAMPLES })
  const composer = new EffectComposer(renderer, target)
  composer.addPass(new RenderPass(scene, camera))
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), R.BLOOM_STRENGTH, R.BLOOM_RADIUS, R.BLOOM_THRESHOLD)
  composer.addPass(bloom)
  composer.addPass(new OutputPass())

  const css2d = new CSS2DRenderer()
  Object.assign(css2d.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
  host.append(css2d.domElement)

  const raycaster = new THREE.Raycaster()
  const pickables = new Map<string, THREE.Object3D>()

  // Camera state.
  let fitRadius = R.FIT_MIN_RADIUS
  let fitted = false // false until the first fitTo, which snaps
  let autoFit = true
  let followId: string | null = null
  let followZoom = false
  const followOffset = new THREE.Vector3()
  const origin = new THREE.Vector3()
  const tmp = new THREE.Vector3()
  const prevTarget = new THREE.Vector3()
  const sph = new THREE.Spherical()
  let cameraFly = true
  let restoreTilt = false // "Fit" brings the camera back to R.FIT_ELEVATION

  // The user moves the camera: stop fit and the follow zoom until "Fit".
  // OrbitControls sends 'start' on each pointer-down, so a plain click must not count.
  // A drag of more than R.DRAG_PX, or a wheel turn, counts.
  const userMoved = (): void => {
    autoFit = false
    followZoom = false
    restoreTilt = false
  }
  const drag = createDragTracker(R.DRAG_PX)
  const onDown = (e: PointerEvent): void => drag.down(e)
  const onMove = (e: PointerEvent): void => {
    if (drag.move(e)) userMoved()
  }
  const onUp = (): void => drag.up()
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  canvas.addEventListener('wheel', userMoved, { passive: true })

  /**
   * The distance that fits the orbit disk of radius R. th is the camera elevation over the
   * orbit plane. The disk is an ellipse on screen: R wide, and R·sin(th) high, with its near
   * edge R·cos(th) closer to the camera.
   */
  function fitDistance(): number {
    const half = THREE.MathUtils.degToRad(camera.fov / 2)
    const tanV = Math.tan(half)
    const tanH = tanV * camera.aspect
    // The absolute value also gives the right distance for a camera below the plane.
    const th = Math.abs(Math.PI / 2 - controls.getPolarAngle())
    const r = fitRadius
    return Math.max(r / tanH, (r * Math.sin(th)) / tanV + r * Math.cos(th)) * R.FIT_MARGIN
  }

  /** Far plane: the fitted radius times R.FAR_PER_FIT, and never closer than the far edge of the system. */
  function setFar(): void {
    const far = Math.max(fitRadius * R.FAR_PER_FIT, camera.position.length() + fitRadius)
    if (Math.abs(far - camera.far) < 1e-6 * far) return
    camera.far = far
    camera.near = Math.max(0.005, far / 20_000)
    camera.updateProjectionMatrix()
  }

  /** Turn the camera toward R.FIT_ELEVATION about the target, by the factor k. */
  function tilt(k: number): void {
    tmp.copy(camera.position).sub(controls.target)
    sph.setFromVector3(tmp)
    const want = Math.PI / 2 - R.FIT_ELEVATION
    sph.phi += (want - sph.phi) * k
    if (Math.abs(want - sph.phi) < 1e-3) restoreTilt = false
    camera.position.copy(controls.target).add(tmp.setFromSpherical(sph))
  }

  /** Move the camera distance from the target toward d, by the factor k. */
  function approach(d: number, k: number): void {
    tmp.copy(camera.position).sub(controls.target)
    const now = tmp.length() || 1
    tmp.multiplyScalar((now + (d - now) * k) / now)
    camera.position.copy(controls.target).add(tmp)
  }

  function resize(): void {
    const w = Math.max(1, host.clientWidth)
    const h = Math.max(1, host.clientHeight)
    const pr = renderer.getPixelRatio()
    renderer.setSize(w, h)
    composer.setPixelRatio(pr)
    composer.setSize(w, h)
    // Bloom at half the CSS size, so the halo has the same size at each pixel ratio.
    bloom.setSize(w / 2, h / 2)
    css2d.setSize(w, h)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(host)
  resize()

  const stage: Stage = {
    renderer,
    scene,
    camera,
    controls,
    composer,
    bloom,
    css2d,
    raycaster,
    pickables,
    resize,
    setPixelRatio(ratio) {
      if (ratio === renderer.getPixelRatio()) return
      renderer.setPixelRatio(ratio)
      resize()
    },
    fitTo(radius) {
      fitRadius = Math.max(R.FIT_MIN_RADIUS, radius)
      controls.maxDistance = fitRadius * R.MAX_DIST_PER_FIT
      if (!fitted) {
        fitted = true
        if (autoFit && followId === null) {
          controls.target.copy(origin)
          approach(fitDistance(), 1)
          controls.update()
        }
      }
      setFar()
    },
    fit() {
      autoFit = true
      restoreTilt = true
      followId = null
      followZoom = false
    },
    follow(id) {
      if (id === null) {
        stage.fit()
        return
      }
      if (id === followId) return
      followId = id
      followZoom = true
      followOffset.set(Number.NaN, 0, 0) // set on the next update
    },
    followed: () => followId,
    setCameraFly(fly) {
      cameraFly = fly
    },
    update(dt, locate, onFollowEnd) {
      const k = cameraFly ? 1 - Math.exp(-R.CAMERA_RATE * Math.max(0, dt)) : 1
      prevTarget.copy(controls.target)
      if (followId !== null) {
        const at = locate(followId)
        // A body that ended or is lost returns the camera to fit.
        if (!at) {
          stage.follow(null)
          onFollowEnd?.()
        } else {
          // The target goes to the body with an offset that decays, so it tracks a moving body exactly.
          if (Number.isNaN(followOffset.x)) followOffset.copy(controls.target).sub(at.p)
          followOffset.multiplyScalar(1 - k)
          controls.target.copy(at.p).add(followOffset)
          camera.position.add(tmp.copy(controls.target).sub(prevTarget))
          if (followZoom) approach(Math.max(R.FOLLOW_DIST_MIN, at.r * R.FOLLOW_DIST_PER_R), k)
        }
      }
      if (followId === null && autoFit) {
        controls.target.lerp(origin, k)
        camera.position.add(tmp.copy(controls.target).sub(prevTarget))
        if (restoreTilt) tilt(k)
        approach(fitDistance(), k)
      }
      controls.update()
      setFar()
    },
    render() {
      composer.render()
      css2d.render(scene, camera)
    },
    dispose() {
      observer.disconnect()
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('wheel', userMoved)
      controls.dispose()
      composer.dispose()
      bloom.dispose()
      target.dispose()
      css2d.domElement.remove()
      renderer.dispose()
    },
  }
  return stage
}
