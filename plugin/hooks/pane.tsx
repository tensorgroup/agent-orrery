// The terminal pane of Agent Orrery: the orrery drawn in text cells beside the chat.
// A Raster element holds the picture and $.ui.blit repaints it about 12 times a second.
// The text list under (or beside) it redraws once a second.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, Timer } from 'claude-code'

import type { Snapshot } from '../contract/snapshot'
import { C } from '../sim/constants'
import { demoSnapshot } from '../sim/demo'
import { applySnapshot, buildTree, createWorld, stepWorld, type World } from '../sim/system'
import { agentLines, columnHeaderLine, headerLine, keyLine, type Line } from '../term/list'
import { encodePng, toBase64 } from '../term/png'
import { createSceneState, encodeCells, IMAGE_MAX_CELLS, renderImage, renderScene, type PixelMode, type SceneState } from '../term/scene'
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
/** The pane runs the simulation at this part of the real speed, so the labels can be read. Births, spirals and fades take longer too. */
const ORBIT_SPEED = 0.5
const RASTER_KEY = 'sky'
const IMAGE_KEY = 'sky-image'
const PROBE_KEY = 'image-probe'
/**
 * Two clear pixels that differ in a byte. The probe shows nothing where images work, and a space
 * where they do not. A source equal to the last drawn sends nothing, so each probe blit sends the
 * other one: an accepted probe is then a real send.
 */
const PROBE_SOURCES = [
  { rgba: 'AAAAAA==', width: 1, height: 1 },
  { rgba: 'AQAAAA==', width: 1, height: 1 },
] as const
/** The image frames may send at most this many base64 bytes a second, so the chat stays responsive. */
const IMAGE_BYTES_PER_S = 3_000_000
/** The longest real gap one frame catches up on. After a longer stall the world jumps no further. */
const MAX_CATCH_UP_S = 0.5
/** Image frames refused right after a mount, in a row, before the pane goes back to cells. */
const IMAGE_DENIES_MAX = 2

/**
 * Where the pane stands with pixel images. probing: cells, with a one-pixel probe Image;
 * on: the picture is an Image; off: cells only (turned off in /config, or images failed).
 */
type ImageState = 'probing' | 'on' | 'off'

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
  /** How many pixels a cell of the picture holds. The /config row sets it at registration. */
  pixels: 'quadrant' as PixelMode,
  image: 'probing' as ImageState,
  /** True while the last terminal render drew the probe. */
  probeMounted: false,
  /** Image frames refused in a row, each the first blit after a mount. */
  imageDenies: 0,
  /** The base64 bytes the image frames may still send: refilled each frame, IMAGE_BYTES_PER_S a second. */
  imageBudget: IMAGE_BYTES_PER_S,
  /** True once the tmux hint was shown. */
  tmuxHinted: false,
  /** True when /config allows images. A failure turns P.image off; a new /orrery probes again. */
  imageAllowed: true,
  /** The frame count at the last probe blit, so the probe asks at most once a second. */
  probeTick: -SECOND_TICKS,
  /** Which of PROBE_SOURCES the probe Image shows now. */
  probeShown: 0,
  /** The last image source sent, and the size it was made for: a render mounts it again rather than make a new one. */
  lastImage: null as { columns: number; rows: number; png: string } | null,
  /** What the mounted picture is: cells, or an image. */
  kind: 'raster' as 'raster' | 'image',
  /** The clock at the last frame, in ms; null until the first frame after an open or a pause. */
  frameAt: null as number | null,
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
  P.lastImage = null
  P.frameAt = null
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

/** The list under the header: the column names, then one line per agent. The render and the once-a-second check both use it. */
export function listLines(s: Snapshot, now: number, width: number): Line[] {
  return [columnHeaderLine(width), ...agentLines(s, now, width)]
}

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
  await probeImage($).catch((err) => $.ui.log(`Agent Orrery image probe: ${message(err)}`, { to: 'debug' }))
  if (P.snapshot !== null) {
    const key = listText([headerLine(P.snapshot, P.now, P.mode), ...listLines(P.snapshot, P.now, P.listW)])
    if (key !== P.listKey) $.ui.invalidate('ui.render')
  }
}

/** The seconds since the last frame, from the clock, and P.now set to the clock. */
async function frameStep($: EngineInterface): Promise<number> {
  const now = await $.clock.now()
  const last = P.frameAt
  P.frameAt = now
  P.now = now
  // The first frame after an open, a pause or a clock step back takes one tick.
  if (last === null || now < last) return FRAME_S
  return Math.min((now - last) / 1000, MAX_CATCH_UP_S)
}

/** One frame: step the world and repaint the raster when its cells changed. */
async function frame($: EngineInterface): Promise<void> {
  P.ticks++
  if (P.ticks % SECOND_TICKS === 0) await secondTick($).catch((err) => $.ui.log(`Agent Orrery pane: ${message(err)}`, { to: 'debug' }))
  if (!P.open || !P.shown) {
    P.frameAt = null
    return
  }
  const dt = await frameStep($)
  P.t += dt
  // The world steps by the real time since the last frame: a late or dropped tick does not slow the motion.
  for (let left = dt; left > 0; left -= C.DT_MAX) P.world = stepWorld(P.world, Math.min(left, C.DT_MAX), ORBIT_SPEED)
  const size = P.size
  if (size === null || P.blitting) return
  if (P.kind === 'image') {
    await imageFrame($, size, dt)
    return
  }
  const f = renderScene(P.world, buildTree(P.world), { ...size, t: P.t, now: P.now, state: P.scene, pixels: P.pixels })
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
    } else {
      P.lastCells = cells
      // The cells are up, so the pane shows: a good moment to ask whether images work.
      if (P.image === 'probing') void probeImage($).catch((err) => $.ui.log(`Agent Orrery image probe: ${message(err)}`, { to: 'debug' }))
    }
  } catch {
    if (P.size === size) P.size = null
  } finally {
    P.blitting = false
  }
}

/** The picture as a base64 PNG, for the Image source. */
function imageSource(size: { columns: number; rows: number }): string {
  const f = renderImage(P.world, buildTree(P.world), { ...size, t: P.t, now: P.now, state: P.scene })
  return toBase64(encodePng(f.rgb, f.width, f.height))
}

/**
 * The source a render mounts: the last frame sent when it fits this size, so a redraw of the list
 * sends nothing new. Otherwise a new frame, paid from the byte budget like the loop's frames.
 */
function mountSource(size: { columns: number; rows: number }): string {
  const last = P.lastImage
  if (last !== null && last.columns === size.columns && last.rows === size.rows) return last.png
  const png = imageSource(size)
  P.imageBudget -= png.length
  P.lastImage = { ...size, png }
  return png
}

/** A blit refusal that says nothing about images: no surface is attached. */
const isNeutralDeny = (deny: string) => deny.startsWith('no-surface')

/** One image frame: within the byte budget, send the next picture. */
async function imageFrame($: EngineInterface, size: { columns: number; rows: number }, dt: number): Promise<void> {
  P.imageBudget = Math.min(IMAGE_BYTES_PER_S, P.imageBudget + IMAGE_BYTES_PER_S * dt)
  // An over-budget frame waits; the budget refills while the world moves on.
  if (P.imageBudget <= 0) return
  const png = imageSource(size)
  P.imageBudget -= png.length
  P.blitting = true
  try {
    const res = await $.ui.blit({ requestId: PANE, key: IMAGE_KEY, source: { png }, columns: size.columns, rows: size.rows })
    if (res.deny === undefined) {
      P.imageDenies = 0
      P.lastImage = { ...size, png }
      return
    }
    // A newer render replaced the mount while the blit waited (a resize, or a switch to cells):
    // the refusal is about the old mount, not about images.
    if (P.size !== size) return
    // Refused. The next blit waits for a new render, so each refusal counted is the first after a mount.
    P.size = null
    if (res.fix === 'tmux-passthrough') {
      // tmux holds images back: draw cells, and keep probing in case passthrough is turned on.
      showTmuxHint($)
      P.image = 'probing'
      $.ui.invalidate('ui.render')
      return
    }
    if (isNeutralDeny(res.deny)) return
    // A hidden or unplaced pane refuses blits too: that says nothing about images.
    const pane = (await $.ui.panes()).find((x) => x.id === PANE)
    if (!pane?.isShown || !pane.isPlaced) return
    // The probe or a tmux refusal may have moved the state while the panes were read.
    if (P.image !== 'on') return
    P.imageDenies++
    if (P.imageDenies >= IMAGE_DENIES_MAX) {
      // Images did not show here: draw cells for the rest of the session.
      P.image = 'off'
      $.ui.log(`Agent Orrery: image frames refused (${res.deny}); the pane draws cells`, { to: 'debug' })
      $.ui.invalidate('ui.render')
    }
  } catch {
    if (P.size === size) P.size = null
  } finally {
    P.blitting = false
  }
}

function showTmuxHint($: EngineInterface): void {
  if (P.tmuxHinted) return
  P.tmuxHinted = true
  $.ui.toast('Agent Orrery: tmux holds back the picture. Turn on allow-passthrough and focus-events in tmux to see it as pixels.', { timeoutMs: 10000 })
}

/** Once a second while probing: ask the terminal to take the one-pixel probe Image. */
async function probeImage($: EngineInterface): Promise<void> {
  if (P.image !== 'probing' || !P.probeMounted || P.ticks - P.probeTick < SECOND_TICKS) return
  P.probeTick = P.ticks
  // Send the source the probe does not show; it shows that one only once a blit is taken.
  const next = 1 - P.probeShown
  const res = await $.ui.blit({ requestId: PANE, key: PROBE_KEY, source: PROBE_SOURCES[next]! })
  if (res.deny === undefined) {
    P.probeShown = next
    P.image = 'on'
    P.imageDenies = 0
    $.ui.invalidate('ui.render')
  } else if (res.fix === 'tmux-passthrough') showTmuxHint($)
  // Another refusal keeps the cells; the probe asks again in a second.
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
  P.frameAt = null
  P.size = null
  P.probeMounted = false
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
  // A new /orrery asks again whether images work, after a failure or a tmux change.
  if (P.imageAllowed && P.image === 'off') {
    P.image = 'probing'
    P.imageDenies = 0
  }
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
  P.probeTick = -SECOND_TICKS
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
  // The column names, one line per agent, and one spare row.
  const listRows = agents + 2
  const room = bodyRows - header - listRows - 1
  const rows = Math.max(6, Math.min(Math.ceil(columns * 0.5), inline ? 14 : 60, room))
  return { side: false, raster: { columns, rows }, listW: columns }
}

export function registerPane(on: On, control: PollControl, pixels: PixelMode = 'quadrant', images = true): void {
  poll = control
  P.pixels = pixels
  P.imageAllowed = images
  P.image = images ? 'probing' : 'off'

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text } = els
    const Raster = 'Raster' in els ? els.Raster : undefined
    const Image = 'Image' in els ? els.Image : undefined
    const s = P.snapshot
    const now = P.now
    const bodyColumns = e.props.bodyColumns
    const bodyRows = e.props.scroll.bodyRows
    const agents = s?.agents.length ?? 1
    const L = layout(bodyColumns, bodyRows, agents, e.props.placement)
    const drawsPicture = Raster !== undefined && !P.colorless && L.raster.columns >= 8
    const listW = drawsPicture ? L.listW : bodyColumns
    P.listW = listW
    const lines: Line[] = s === null ? [] : listLines(s, now, listW)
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
      if (isTerminal) {
        P.size = null
        P.probeMounted = false
      }
      return (
        <Box flexDirection="column">
          {line(header, -1)}
          {list}
        </Box>
      )
    }
    const useImage = isTerminal && Image !== undefined && P.image === 'on'
    let picture
    if (useImage) {
      const size = { columns: Math.min(IMAGE_MAX_CELLS, L.raster.columns), rows: Math.min(IMAGE_MAX_CELLS, L.raster.rows) }
      P.size = size
      P.kind = 'image'
      P.probeMounted = false
      picture = <Image key={IMAGE_KEY} columns={size.columns} rows={size.rows} source={{ png: mountSource(size) }} alt=" " />
    } else {
      const size = { columns: Math.min(512, L.raster.columns), rows: Math.min(256, L.raster.rows) }
      const f = renderScene(P.world, buildTree(P.world), { ...size, t: P.t, now: P.now, state: P.scene, pixels: P.pixels })
      const cells = encodeCells(f.words)
      if (isTerminal) {
        P.size = size
        P.kind = 'raster'
        P.lastCells = cells
      }
      picture = <Raster key={RASTER_KEY} columns={size.columns} rows={size.rows} cells={cells} />
    }
    // While probing, a one-pixel Image at the end of the header asks whether this terminal shows images.
    const probes = isTerminal && Image !== undefined && P.image === 'probing'
    if (isTerminal) P.probeMounted = probes
    const top = probes && Image !== undefined ? (
      <Box flexDirection="row">
        {line(header, -1)}
        <Image key={PROBE_KEY} columns={1} rows={1} source={PROBE_SOURCES[P.probeShown]!} alt=" " />
      </Box>
    ) : line(header, -1)
    return (
      <Box flexDirection="column">
        {top}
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
  P.probeTick = -SECOND_TICKS
  startLoop($)
  $.ui.invalidate('ui.render')
}
