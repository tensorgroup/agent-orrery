import './style.css'
import { emptySession, type Snapshot } from '../../contract/snapshot'
import { createDemo, createLoadFixture, demoSnapshot } from './data/demo'
import { connectLive, type ConnState, type Source } from './data/live'
import { C } from './sim/constants'
import { applySnapshot, createWorld, stepWorld } from './sim/system'
import { renderHeader } from './ui/header'
import { renderTree } from './ui/tree'

const STATUS_TEXT: Record<ConnState, string> = {
  connecting: 'Connecting to the bridge.',
  live: '',
  stale: 'No new data for 15 seconds.',
  disconnected: 'The bridge is not reachable. The page tries again.',
  unpaired: 'Run /orrery again.',
  'new-session': 'New session. No agents yet.',
}

const header = document.getElementById('header')!
const tree = document.getElementById('tree')!
const statusLine = document.getElementById('status')!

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

function draw(): void {
  renderHeader(header, snap, conn, now())
  renderTree(tree, snap, selected, (id) => {
    selected = id
    draw()
  })
  statusLine.textContent = STATUS_TEXT[conn]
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

// Step the simulation each frame. A fixed clock moves with these frame times.
let lastFrame: number | null = null
function frame(ts: number): void {
  const dt = lastFrame === null ? 0 : Math.min(Math.max((ts - lastFrame) / 1000, 0), C.DT_MAX)
  lastFrame = ts
  stepWorld(world, dt)
  if (fixedClock) advanceClock(dt * 1000)
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

// The session time in the header changes each second.
window.setInterval(draw, 1000)
draw()
