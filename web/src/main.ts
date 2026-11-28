import './style.css'
import { emptySession, type Snapshot } from '../../contract/snapshot'
import { connectLive, type ConnState } from './data/live'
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

let snap: Snapshot = emptySession(Date.now())
let conn: ConnState = 'connecting'
let selected: string | null = null

function draw(): void {
  renderHeader(header, snap, conn, Date.now())
  renderTree(tree, snap, selected, (id) => {
    selected = id
    draw()
  })
  statusLine.textContent = STATUS_TEXT[conn]
}

const source = connectLive({
  fetch: window.fetch.bind(window),
  EventSource: window.EventSource,
  storage: window.sessionStorage,
  now: () => Date.now(),
  loc: window.location,
  hist: window.history,
  setInterval: window.setInterval.bind(window),
})
source.subscribe(
  (s) => {
    snap = s
    draw()
  },
  (c) => {
    conn = c
    draw()
  },
)
// The session time in the header changes each second.
window.setInterval(draw, 1000)
draw()
