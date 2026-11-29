// The terminal pane of Agent Orrery: the orrery drawn in text cells beside the chat.
// A Raster element holds the picture and $.ui.blit repaints it about 12 times a second.
// The text list under (or beside) it redraws once a second.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, Timer } from 'claude-code'

import type { Snapshot } from '../contract/snapshot'
import { demoSnapshot } from '../sim/demo'
import { applySnapshot, buildTree, createWorld, stepWorld, type World } from '../sim/system'
import { agentLines, headerLine, keyLine, type Line } from '../term/list'
import { createSceneState, encodeCells, renderScene, type SceneState } from '../term/scene'
import type { Announce, PaneMode, PaneState } from '../types'
import { otherAnnounce, stepAsideText, yieldsTo } from './agent-visualizer'

export const PANE = 'orrery'
export const TITLE = 'Agent Orrery'
export const PLUGIN = 'agent-orrery'
export const COMMAND = 'orrery'
const FRAME_MS = 80
const FRAME_S = FRAME_MS / 1000
const SECOND_TICKS = Math.round(1000 / FRAME_MS)
const DEMO_SEED = 1
const RASTER_KEY = 'sky'

export const paneAtom = atom({ plugin: 'agent-orrery', key: 'pane' } as const,
  { open: false, mode: 'live', demoT0: null, colorless: false } as PaneState, { shape: 'pane-3' })
/** The agent-visualizer announce: written only when the pane opens, so other visualizers step aside. */
export const announceAtom = atom({ plugin: 'agent-orrery', key: 'agentVisualizer' } as const,
  { title: TITLE, command: COMMAND, openedAt: 0, isAuto: false } as Announce, { shape: 'agent-visualizer-1' })

/** What the module keeps. A reload starts it over; paneAtom brings the mode back. */
const P = {
  open: false,
  mode: 'live' as PaneMode,
  demoT0: 0,
  openedAt: 0,
  /** True when the pane opened by itself at session start. */
  isAuto: false,
  /** True once this open was announced. An open the engine has not placed yet waits. */
  announced: false,
  /** Counts opens and stops, so an open that waited on $.ui.open knows it is out of date. */
  gen: 0,
  world: createWorld() as World,
  scene: createSceneState() as SceneState,
  snapshot: null as Snapshot | null,
  /** Epoch ms of the picture, moved on each frame and set from each snapshot. */
  now: 0,
  /** Animation time in seconds. */
  t: 0,
  ticks: 0,
  timer: null as Timer | null,
  /** The mounted raster size. Null until a render mounts one, and after a refused blit. */
  size: null as { columns: number; rows: number } | null,
  lastCells: '',
  blitting: false,
  shown: true,
  colorless: false,
  /** The list width of the last render, so the once-a-second check builds the same text. */
  listW: 80,
  /** The text of the list at the last render, so the list redraws only when it changes. */
  listKey: '',
}

/**
 * What the pane needs from the poll in register.ts: a stop when the pane closes.
 * register.ts starts the poll itself after an open, when paneWantsLive() is true.
 */
export type PollControl = { idle: () => void }

/** True while the pane is open. */
export const paneIsOpen = (): boolean => P.open

/** True while the pane shows live data: the poll must run for it. */
export const paneWantsLive = (): boolean => P.open && P.mode === 'live'

/** A live snapshot from the poll. A demo pane ignores it. */
export function paneTakeSnapshot(s: Snapshot): void {
  if (!paneWantsLive()) return
  P.world = applySnapshot(P.world, s)
  P.snapshot = s
  P.now = s.t
}

/** After /clear: start the picture over. */
export function paneClear(): void {
  if (P.mode !== 'live') return
  P.world = createWorld()
  P.snapshot = null
  P.listKey = ''
}

function resetPicture(): void {
  P.world = createWorld()
  P.scene = createSceneState()
  P.snapshot = null
  P.lastCells = ''
  P.listKey = ''
  P.t = 0
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Feed the demo its snapshot for this second. */
function demoStep(now: number): void {
  const s = demoSnapshot(DEMO_SEED, Math.max(0, now - P.demoT0), P.demoT0)
  P.world = applySnapshot(P.world, s)
  P.snapshot = s
  P.now = s.t
}

const listText = (lines: Line[]) => lines.map((l) => l.map((s) => s.t).join('')).join('\n')

/** Once a second: the demo data, whether the pane shows, the kept record, the list. */
async function secondTick($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  if (P.mode === 'demo') demoStep(now)
  const mine = (await $.ui.panes()).find((p) => p.id === PANE)
  if (!mine) {
    // The pane went away without a close we heard.
    stopPane()
    return
  }
  P.shown = mine.isShown && mine.isPlaced
  // An open that waited for room announces when the engine places it.
  if (mine.isPlaced && !P.announced && P.open) await announce($, await $.clock.now())
  // /clear starts a new $.state: write the record into it, so a reload finds the pane.
  const kept = await read($, paneAtom)
  // A step-aside can close the pane while the reads above wait: check again before the write.
  if (P.open && (!kept.open || kept.mode !== P.mode || kept.colorless !== P.colorless)) {
    await update($, paneAtom, (p) => ({ ...p, open: true, mode: P.mode, demoT0: P.mode === 'demo' ? P.demoT0 : null, colorless: P.colorless }))
  }
  if (!P.shown) return
  // A refused blit waits for a render: ask for one, at most once a second.
  if (P.size === null) {
    $.ui.invalidate('ui.render')
    return
  }
  if (P.snapshot !== null) {
    const key = listText([headerLine(P.snapshot, P.now, P.mode), ...agentLines(P.snapshot, P.now, P.listW)])
    if (key !== P.listKey) $.ui.invalidate('ui.render')
  }
}

/** One frame: step the world and repaint the raster when its cells changed. */
async function frame($: EngineInterface): Promise<void> {
  P.ticks++
  if (P.ticks % SECOND_TICKS === 0) await secondTick($).catch((err) => $.ui.log(`Agent Orrery pane: ${message(err)}`, { to: 'debug' }))
  if (!P.open || !P.shown) return
  P.t += FRAME_S
  P.now += FRAME_MS
  P.world = stepWorld(P.world, FRAME_S)
  const size = P.size
  if (size === null || P.blitting) return
  const f = renderScene(P.world, buildTree(P.world), { ...size, t: P.t, now: P.now, state: P.scene })
  const cells = encodeCells(f.words)
  if (cells === P.lastCells) return
  P.blitting = true
  try {
    const res = await $.ui.blit({ requestId: PANE, key: RASTER_KEY, cells, columns: size.columns, rows: size.rows })
    // Refused: wrong size, not mounted, or no surface. Wait for the next render.
    // Refused: not mounted, another size, or no surface. Forget the size only if no newer
    // render replaced it meanwhile; the once-a-second tick then asks for a new render.
    if (res.deny !== undefined) {
      if (P.size === size) P.size = null
    } else P.lastCells = cells
  } catch {
    if (P.size === size) P.size = null
  } finally {
    P.blitting = false
  }
}

function startLoop($: EngineInterface): void {
  if (P.timer !== null) return
  let busy = false
  P.timer = $.clock.every(FRAME_MS, () => {
    if (busy) return
    busy = true
    void frame($)
      .catch((err) => $.ui.log(`Agent Orrery pane frame: ${message(err)}`, { to: 'debug' }))
      .finally(() => {
        busy = false
      })
  })
}

let poll: PollControl | null = null

function stopPane(): void {
  P.gen++
  P.open = false
  P.timer?.cancel()
  P.timer = null
  P.size = null
  poll?.idle()
}

/** Write the announce, so other agent visualizers step aside. */
async function announce($: EngineInterface, now: number): Promise<void> {
  P.announced = true
  P.openedAt = now
  await update($, announceAtom, () => ({ title: TITLE, command: COMMAND, openedAt: now, isAuto: P.isAuto }))
}

/** Open the pane, live or demo. Returns the command's text. */
export async function openPane($: EngineInterface, mode: PaneMode, colorless: boolean, isAuto = false): Promise<string> {
  const now = await $.clock.now()
  const same = P.open && P.mode === mode
  if (!same) resetPicture()
  P.mode = mode
  P.colorless = colorless
  P.now = now
  if (mode === 'demo' && !same) P.demoT0 = now
  if (mode === 'demo') demoStep(now)
  P.open = true
  P.shown = true
  P.openedAt = now
  P.isAuto = isAuto
  const gen = ++P.gen
  // A demo pane reads no live data: let the poll stop when the bridge does not need it.
  if (mode === 'demo') poll?.idle()
  let placed: Awaited<ReturnType<typeof $.ui.open>>
  try {
    placed = await $.ui.open({ id: PANE, title: TITLE })
  } catch (err) {
    stopPane()
    return `Agent Orrery could not open its pane: ${message(err)}.`
  }
  // Another agent visualizer opened while this open waited: it keeps the screen.
  if (gen !== P.gen || !P.open) {
    // The open may have landed after the step-aside closed the pane: close it again.
    await $.ui.close({ id: PANE }).catch(() => undefined)
    return `${TITLE} stepped aside: another agent visualizer opened.`
  }
  await update($, paneAtom, (p) => ({ ...p, open: true, mode, demoT0: mode === 'demo' ? P.demoT0 : null, colorless }))
  // Start the loop only now: its once-a-second check closes a pane that $.ui.panes() does not list.
  P.ticks = 0
  startLoop($)
  // Tell the other agent visualizers that this one is now in front, once it shows.
  P.announced = false
  if (placed.isPlaced) await announce($, now)
  else P.shown = false
  $.ui.invalidate('ui.render')
  if (!placed.isPlaced) return `Agent Orrery will show when there is room: ${placed.reason}`
  return mode === 'demo' ? 'Agent Orrery is open with made-up demo agents.' : 'Agent Orrery is open.'
}

/** The raster size for a pane body. The rest of the body holds the header and the list. */
export function layout(columns: number, bodyRows: number, agents: number, placement: string) {
  const header = 1
  const inline = placement === 'inline'
  if (columns >= 110) {
    // Side by side: the picture on the left, the list on the right.
    const listW = Math.min(72, Math.max(46, Math.floor(columns * 0.4)))
    const rows = Math.max(6, Math.min(inline ? 16 : 60, bodyRows - header))
    return { side: true, raster: { columns: columns - listW - 2, rows }, listW }
  }
  const listRows = agents + 1
  const room = bodyRows - header - listRows - 1
  const rows = Math.max(6, Math.min(Math.ceil(columns * 0.5), inline ? 14 : 60, room))
  return { side: false, raster: { columns, rows }, listW: columns }
}

export function registerPane(on: On, control: PollControl): void {
  poll = control

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text } = els
    const Raster = 'Raster' in els ? els.Raster : undefined
    const s = P.snapshot
    const now = P.now
    const bodyColumns = e.props.bodyColumns
    const bodyRows = e.props.scroll.bodyRows
    const agents = s?.agents.length ?? 1
    const L = layout(bodyColumns, bodyRows, agents, e.props.placement)
    const drawsPicture = Raster !== undefined && !P.colorless && L.raster.columns >= 8
    const listW = drawsPicture ? L.listW : bodyColumns
    P.listW = listW
    const lines: Line[] = s === null ? [] : agentLines(s, now, listW)
    const header: Line = s === null ? [{ t: '☉ AGENT ORRERY', bold: true }, { t: '  waiting for the first snapshot', dim: true }] : headerLine(s, now, P.mode)
    if (s !== null) P.listKey = listText([header, ...lines])
    const span = (x: Line[number], i: number) => (
      <Text key={String(i)} color={x.color} bold={x.bold} dimColor={x.dim}>{x.t}</Text>
    )
    const line = (l: Line, i: number) => <Text key={`l${i}`} wrap="truncate">{l.map(span)}</Text>
    const list = (
      <Box flexDirection="column">
        {lines.map(line)}
        {L.side && lines.length + 2 < L.raster.rows ? <Box marginTop={1}>{line(keyLine(), 999)}</Box> : null}
      </Box>
    )
    // One size for the blits: only the terminal, the surface with Raster, may change it.
    const isTerminal = e.surface === 'terminal'
    if (!drawsPicture) {
      if (isTerminal) P.size = null
      return (
        <Box flexDirection="column">
          {line(header, -1)}
          {list}
        </Box>
      )
    }
    const size = { columns: Math.min(512, L.raster.columns), rows: Math.min(256, L.raster.rows) }
    const f = renderScene(P.world, buildTree(P.world), { ...size, t: P.t, now: P.now, state: P.scene })
    const cells = encodeCells(f.words)
    if (isTerminal) {
      P.size = size
      P.lastCells = cells
    }
    const picture = <Raster key={RASTER_KEY} columns={size.columns} rows={size.rows} cells={cells} />
    return (
      <Box flexDirection="column">
        {line(header, -1)}
        {L.side ? (
          <Box flexDirection="row">
            {picture}
            <Box marginLeft={2} flexDirection="column" width={L.listW}>{list}</Box>
          </Box>
        ) : (
          <Box flexDirection="column">
            {picture}
            {list}
          </Box>
        )}
      </Box>
    )
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    try {
      if (!(await $.ui.panes()).some((p) => p.id === PANE)) {
        stopPane()
        await update($, paneAtom, (p) => ({ ...p, open: false }))
      }
    } catch (err) {
      // A closing session may refuse the write. The next open writes it again.
      $.ui.log(`Agent Orrery close: ${message(err)}`, { to: 'debug' })
    }
    return closed
  })

  // Another agent visualizer opened its view: the newest open keeps the screen. The matcher
  // names the key alone, so the engine passes every plugin's write of it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a key-only matcher hears other plugins' keys
  on('state.set', { key: 'agentVisualizer' } as never, async ($: EngineInterface, e: any, next: any) => {
    const res = await next(e)
    try {
      const other = otherAnnounce(e, PLUGIN)
      if (other === null || !P.open || (res as { value?: { isSet?: boolean } }).value?.isSet !== true) return res
      if (yieldsTo(other, PLUGIN, P.openedAt)) {
        const wasAuto = P.isAuto
        // An open still waiting on $.ui.open sees the bumped counter and closes when it lands.
        P.gen++
        await $.ui.close({ id: PANE }).catch((err) => $.ui.log(`Agent Orrery close: ${message(err)}`, { to: 'debug' }))
        // A refused close leaves the pane as it was, with no toast.
        if ((await $.ui.panes()).some((p) => p.id === PANE)) return res
        stopPane()
        await update($, paneAtom, (p) => ({ ...p, open: false }))
        $.ui.toast(stepAsideText(TITLE, COMMAND, other, wasAuto), { timeoutMs: 8000 })
      }
    } catch (err) {
      $.ui.log(`Agent Orrery step-aside: ${message(err)}`, { to: 'debug' })
    }
    return res
  })
}

/** After a reload: the engine keeps the pane, so start its loop again in the kept mode. */
export async function resumePane($: EngineInterface): Promise<void> {
  const isUp = (await $.ui.panes()).some((p) => p.id === PANE)
  const kept = await read($, paneAtom)
  if (!isUp) {
    if (kept.open) await update($, paneAtom, (p) => ({ ...p, open: false }))
    return
  }
  const now = await $.clock.now()
  resetPicture()
  P.mode = kept.mode
  P.colorless = kept.colorless
  P.demoT0 = kept.demoT0 ?? now
  P.now = now
  P.open = true
  P.shown = true
  const announced = await read($, announceAtom)
  P.openedAt = announced.openedAt || now
  P.isAuto = announced.isAuto
  P.announced = true
  if (P.mode === 'demo') demoStep(now)
  P.ticks = 0
  startLoop($)
  $.ui.invalidate('ui.render')
}
