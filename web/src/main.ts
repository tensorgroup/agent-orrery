import './style.css'
import type { Vector3 } from 'three'
import { emptySession, type Snapshot } from '../../plugin/contract/snapshot'
import { createDemo, createLoadFixture, demoSnapshot } from './data/demo'
import { connectLive, type ConnState, type Source } from './data/live'
import { createBakeQueue } from './render/bake-queue'
import { createBodies, drawPositions, isSunBody } from './render/bodies'
import { R } from './render/constants'
import { createGauges, cssPxPerUnit } from './render/gauge'
import { createLabels } from './render/labels'
import { adaptPixelRatio, startLoop, type PixelState } from './render/loop'
import { pickBody } from './render/pick'
import { createMoons } from './render/moon'
import { createPlanets } from './render/planet'
import { createStage, type Stage } from './render/scene'
import { createBurstGate, createStatusFx } from './render/status'
import { createSky } from './render/sky'
import { createSun } from './render/sun'
import { createTrails } from './render/trail'
import { applySnapshot, buildTree, createWorld, stepWorld, type Body, type World } from '../../plugin/sim/system'
import { renderControls } from './ui/controls'
import { renderHeader } from './ui/header'
import { renderKey } from './ui/key'
import { motionPrefs } from './ui/motion'
import { renderTree } from './ui/tree'

const STATUS_TEXT: Record<ConnState, string> = {
  connecting: 'Connecting to the bridge.',
  live: '',
  stale: 'No new data for 15 seconds.',
  disconnected: 'The bridge is not reachable. The page tries again.',
  unpaired: 'Run /orrery-in-browser again.',
  'new-session': 'New session. No agents yet.',
  'other-user': 'The bridge refused this browser: it does not run as your user. Open the URL in a browser that runs as you.',
}

const header = document.getElementById('header')!
const tree = document.getElementById('tree')!
const statusLine = document.getElementById('status')!
const stageEl = document.getElementById('stage')!
const controlsEl = document.getElementById('controls')!
const keyEl = document.getElementById('key')!
const motion = motionPrefs((q) => window.matchMedia(q))
let keyDepth: number | null | undefined

// URL parameters. ?demo=1 and load=<n> need no pairing.
const params = new URLSearchParams(window.location.search)
const loadParam = params.get('load')
const loadN = loadParam !== null && /^\d+$/.test(loadParam) ? Number(loadParam) : null
const demoMode = params.get('demo') === '1' && loadN === null
const offline = demoMode || loadN !== null
const seed = Number.isFinite(Number(params.get('seed'))) && params.get('seed') !== null ? Number(params.get('seed')) : 1
const fixedClock = params.get('clock') === 'fixed'
const aheadParam = Number(params.get('t'))
const aheadS = offline && Number.isFinite(aheadParam) && aheadParam > 0 ? aheadParam : 0
const FIXED_START = 1_800_000_000_000
const STEP_S = 0.1

// The page clock. A fixed clock moves only with frames. Otherwise it is the wall clock plus a skew.
let clockMs = FIXED_START
let skewMs = 0
const now = (): number => (fixedClock ? clockMs : Date.now() + skewMs)
const advanceClock = (ms: number): void => {
  if (fixedClock) clockMs += ms
  else skewMs += ms
}

// The demo has no pairing. Remove any pair code from the address bar.
if (offline && window.location.hash) {
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
}

const world = createWorld()
let snap: Snapshot = emptySession(now())
let conn: ConnState = 'connecting'
let selected: string | null = null
let speed = 1
let stage: Stage | null = null
let noGl = false
/** True after a GPU reset. The baked textures are empty then, so the page asks for a reload. */
let glLost = false

function draw(): void {
  renderHeader(header, snap, conn, now())
  renderTree(tree, snap, selected, select, now())
  if (snap.session.depthLimit !== keyDepth) {
    keyDepth = snap.session.depthLimit
    renderKey(keyEl, keyDepth)
  }
  statusLine.textContent = noGl
    ? 'This browser cannot show WebGL. The agent tree still works.'
    : glLost
      ? 'The graphics were reset. Reload the page.'
      : STATUS_TEXT[conn]
}

/** Select a body. The camera then follows it. */
function select(id: string | null): void {
  selected = id
  stage?.follow(id)
  draw()
}

function feed(s: Snapshot): void {
  snap = s
  applySnapshot(world, s)
}

let source: Source
if (loadN !== null) {
  const fixture = createLoadFixture(loadN, now())
  feed(fixture)
  conn = 'live'
  source = {
    subscribe(onSnapshot, onState) {
      onState('live')
      onSnapshot(fixture)
      return () => {}
    },
  }
  runAhead(() => {})
} else if (demoMode) {
  const base = now()
  source = createDemo({ seed, now }) // The demo reads its start time here.
  runAhead((elapsedMs) => feed(demoSnapshot(seed, elapsedMs, base)))
} else {
  source = connectLive({
    fetch: window.fetch.bind(window),
    EventSource: window.EventSource,
    storage: window.sessionStorage,
    now: () => Date.now(),
    loc: window.location,
    hist: window.history,
    setInterval: window.setInterval.bind(window),
  })
}

/** Run the page ahead by t seconds, before the first frame, in 0.1 s steps. */
function runAhead(onSecond: (elapsedMs: number) => void): void {
  onSecond(0)
  const steps = Math.round(aheadS / STEP_S)
  for (let i = 1; i <= steps; i++) {
    const elapsedMs = Math.round(i * STEP_S * 1000)
    if (elapsedMs % 1000 === 0) onSecond(elapsedMs)
    stepWorld(world, STEP_S)
  }
  advanceClock(steps * STEP_S * 1000)
}

source.subscribe(
  (s) => {
    feed(s)
    draw()
  },
  (c) => {
    conn = c
    draw()
  },
)

/** The outer edge of the sun's system: the outermost apoapsis plus that body's own extent. */
function systemRadius(w: World): number {
  let r = 0
  for (const b of w.bodies.values()) {
    if (isSunBody(b)) r = Math.max(r, b.r.x)
    else if (b.level === 1 && b.phase !== 'gone') r = Math.max(r, b.a.x * (1 + b.el.e) + b.extent)
  }
  return r
}

// The renderer. Without WebGL the page still shows the header and the tree.
const canvas = document.createElement('canvas')
stageEl.append(canvas)
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault()
  glLost = true
  draw()
})
try {
  stage = createStage(canvas)
} catch {
  stage = null
  noGl = true
  canvas.remove()
}

if (stage) {
  const st = stage
  const sky = createSky(st.renderer)
  st.scene.add(sky.object)
  const sun = createSun()
  st.scene.add(sun.object)
  // Planets and moons get family surfaces. One queue does their bakes, one bake per frame.
  // A body shows a grey sphere until its bake is ready.
  const bakes = createBakeQueue()
  // One flash gate for the whole scene: lightning, done and failed bursts share it.
  const flash = { flashes: motion.flashes, gate: createBurstGate() }
  const planets = createPlanets(st, bakes, flash)
  const moons = createMoons(st, bakes)
  const gauges = createGauges(st)
  const trails = createTrails(st.scene)
  const labels = createLabels(st)
  const fx = createStatusFx(st.scene, flash)
  st.setCameraFly(motion.cameraFly)
  const bodies = createBodies(st, (b) => !planets.has(b.id) && !moons.has(b.id))
  let pos = new Map<string, Vector3>()

  renderControls(controlsEl, {
    speed,
    onSpeed: (s) => {
      speed = s
    },
    onFit: () => {
      st.fit()
      select(null)
    },
  })

  // The fit radius changes slowly, so set it each second. The first call snaps the camera.
  let fitR = systemRadius(world)
  st.fitTo(fitR)
  window.setInterval(() => {
    fitR = systemRadius(world)
    st.fitTo(fitR)
  }, 1000)

  // A click (not a drag) picks the nearest body under the pointer.
  let down: { x: number; y: number } | null = null
  canvas.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY }
  })
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return
    down = null
    const rect = canvas.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * 2 - 1
    const y = -((e.clientY - rect.top) / rect.height) * 2 + 1
    const id = pickBody(st, world, x, y)
    if (id !== null) select(id)
  })

  // The body under the pointer shows its label. Check it only after the pointer moved.
  let pointer: { x: number; y: number } | null = null
  let hovered: string | null = null
  let hoverDirty = false
  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect()
    pointer = { x: ((e.clientX - rect.left) / rect.width) * 2 - 1, y: -((e.clientY - rect.top) / rect.height) * 2 + 1 }
    hoverDirty = true
  })
  canvas.addEventListener('pointerleave', () => {
    pointer = null
    hovered = null
  })

  // A read-only debug hook for the smoke and frame-time scripts. Never set in live mode.
  if (offline) {
    ;(window as unknown as { __orrery: unknown }).__orrery = {
      textures: (): number => st.renderer.info.memory.textures,
      /** The radius of a body in scene units. */
      radius: (id: string): number | null => world.bodies.get(id)?.r.x ?? null,
      /** The height of a body on screen, as a fraction of the stage height. */
      fill: (id: string): number | null => {
        const b = world.bodies.get(id)
        const p = pos.get(id)
        if (!b || !p) return null
        return (2 * b.r.x * cssPxPerUnit(st, p)) / Math.max(1, stageEl.clientHeight)
      },
    }
  }

  const pxMax = Math.min(window.devicePixelRatio || 1, R.PIXEL_RATIO_MAX)
  let px: PixelState = { ratio: pxMax, frames: [], stableSince: performance.now() }

  // Each frame: step the simulation, then draw it. A fixed clock moves with these frame times.
  startLoop((dt) => {
    stepWorld(world, dt, speed * motion.orbitSpeed)
    if (fixedClock) advanceClock(dt * 1000)
    pos = drawPositions(world, buildTree(world))
    // Bake first, then sync the views, then the grey spheres. So a new view replaces its
    // grey sphere in the same frame, and a new view is never drawn before it has a position.
    bakes.tick()
    planets.sync(world, pos)
    moons.sync(world, pos)
    bodies.sync(world, pos)
    let sunBody: Body | null = null
    for (const b of world.bodies.values()) if (isSunBody(b) && b.phase !== 'gone') sunBody = b
    if (sunBody) {
      sun.surface.userData.bodyId = sunBody.id
      st.pickables.set(sunBody.id, sun.surface)
      sun.object.position.copy(pos.get(sunBody.id)!)
      sun.update(sunBody.row, sunBody.r.x, world.t)
    } else {
      sun.update(null, 0, world.t)
      for (const [id, o] of st.pickables) if (o === sun.surface) st.pickables.delete(id)
    }
    st.update(dt, (id) => {
      const p = pos.get(id)
      const b = world.bodies.get(id)
      // Only a live body can be followed. An ended body returns the camera to fit.
      return p && b && (b.phase === 'forming' || b.phase === 'orbit') ? { p, r: b.r.x } : null
    }, () => {
      // The followed body ended: the tree row is no longer selected.
      selected = null
      draw()
    })
    // The reading layer uses the camera of this frame.
    if (hoverDirty) {
      hoverDirty = false
      hovered = pointer ? pickBody(st, world, pointer.x, pointer.y) : null
    }
    // Moon labels and moon rings show when the camera follows a body, or when it is closer than the fit radius.
    const zoomNear = st.followed() !== null || st.camera.position.distanceTo(st.controls.target) < fitR
    gauges.sync(world, pos, { zoomNear, selected, hovered })
    trails.sync(world, pos, now())
    fx.sync(world, pos, performance.now(), (p) => cssPxPerUnit(st, p))
    labels.sync(world, pos, now(), {
      selected,
      hovered,
      zoomNear,
      size: { w: stageEl.clientWidth, h: stageEl.clientHeight },
      pxPerUnit: (p) => cssPxPerUnit(st, p),
      ringPx: gauges.ringPx,
    })
    st.render()
    px = adaptPixelRatio(px, dt * 1000, performance.now(), pxMax)
    st.setPixelRatio(px.ratio)
  })
} else {
  // No renderer: the simulation still steps, so the fixed clock still moves.
  startLoop((dt) => {
    stepWorld(world, dt, speed * motion.orbitSpeed)
    if (fixedClock) advanceClock(dt * 1000)
  })
}

// The session time in the header changes each second.
window.setInterval(draw, 1000)
draw()
