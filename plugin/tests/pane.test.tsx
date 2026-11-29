import type { On } from 'claude-code'
import { type Engine, expect, mock, test, type TestBody } from 'claude-code/testing'

import { otherAnnounce, yieldsTo } from '../hooks/agent-visualizer'

const START = { cwd: '/work/project', surface: 'terminal', isInteractive: true } as const
const NOW = 1_000_000

type Blit = { requestId: string; key: string; cells?: string; source?: { png?: string; rgba?: string }; columns?: number; rows?: number }

/** Fakes for the engine beneath the plugin. The arrays record what the plugin did. */
type Row = { key: string; value: unknown }

function engine(on: On, opts: { unplaced?: boolean; blitDeny?: boolean; denyKeys?: string[]; denyFix?: 'tmux-passthrough'; seed?: Record<string, { shape: string; value: unknown }>; panesAtStart?: string[]; rows?: Row[] } = {}) {
  const clock = mock.clock(on, { now: NOW })
  const panes = new Map<string, { id: string; title: string; isShown: boolean; isFocused: boolean; isPlaced: boolean }>()
  for (const id of opts.panesAtStart ?? []) panes.set(id, { id, title: id, isShown: true, isFocused: false, isPlaced: true })
  const opens: string[] = []
  const closes: Array<{ id: string; origin: string }> = []
  const blits: Blit[] = []
  const runs: string[][] = []
  const spawns: string[][] = []
  const sets: Array<{ plugin: string; key: string; value: unknown }> = []
  const agents: unknown[] = []
  let invalidations = 0
  let agentReads = 0
  const rows: Row[] = opts.rows ?? [{ key: 'agent-orrery.agentVisualizerAutoOpen', value: false }]
  const configSets: Row[] = []
  const toasts: string[] = []

  on('config.list', () => ({ value: rows as never }))
  on('config.set', (_, e) => {
    configSets.push({ key: e.key, value: e.value })
    const row = rows.find((r) => r.key === e.key)
    if (row) row.value = e.value
    return { value: e.value }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })

  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('ui.log', () => ({ value: undefined }))
  on('session.model', () => ({ value: 'Opus 5.5' }))
  on('session.usage', () => ({
    value: { startedAt: 900_000, context: { tokens: 1000, window: 200_000 }, rateLimits: [], cost: { usd: 0.5 } },
  }))
  on('agent.list', () => {
    agentReads++
    return { value: agents as never }
  })
  on('agent.limits', () => ({ value: { concurrent: 10, depth: 3, isBackgroundEnabled: true } }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('process.spawn', async function* (_, e) {
    spawns.push([...e.argv])
    return { value: { code: 0, signal: null } }
  })
  on('ui.open', (_, e) => {
    opens.push(e.id)
    const isPlaced = !opts.unplaced
    panes.set(e.id, { id: e.id, title: e.title ?? e.id, isShown: isPlaced, isFocused: false, isPlaced })
    return { value: isPlaced ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'the terminal is too narrow' } }
  })
  on('ui.panes', () => ({ value: [...panes.values()] }))
  on('ui.close', (_, e) => {
    closes.push({ id: e.id, origin: e.origin.kind })
    panes.delete(e.id)
    return { value: undefined }
  })
  on('ui.blit', (_, e) => {
    blits.push(e as Blit)
    if (opts.blitDeny) return { value: { deny: 'not mounted' } }
    // A terminal that draws an Image's alt refuses that Image's blits.
    if (opts.denyKeys?.includes(e.key)) return { value: opts.denyFix ? { deny: 'tmux holds images back', fix: opts.denyFix } : { deny: 'the image draws its alt here' } }
    return { value: {} }
  })
  on('ui.invalidate', () => {
    invalidations++
    return { value: undefined }
  })
  on('state.get', async (_, e, next) => {
    const read = await next(e)
    const seeded = opts.seed?.[e.key]
    return read.value?.version === 0 && seeded ? { value: { value: seeded, version: 0 } } : read
  })
  on('state.set', async (_, e, next) => {
    sets.push({ plugin: e.plugin, key: e.key, value: e.value })
    return next(e)
  })
  const lastSet = (key: string) => [...sets].reverse().find((s) => s.plugin === 'agent-orrery' && s.key === key)?.value as
    | { shape: string; value: Record<string, unknown> }
    | undefined
  return {
    clock, panes, opens, closes, blits, runs, spawns, sets, agents, lastSet, configSets, toasts,
    invalidations: () => invalidations,
    agentReads: () => agentReads,
  }
}

/** A test after a claim, with auto-open off: the pane opens only by command. Images are off, so the picture is cells. */
const ptest = (name: string, body: TestBody) =>
  test(name, { options: { agentVisualizerAutoOpen: false, agentVisualizerClaimed: true, imagePixels: false } }, body)

/** As ptest, with images allowed: the pane probes the terminal and may draw the picture as an Image. */
const itest = (name: string, body: TestBody) =>
  test(name, { options: { agentVisualizerAutoOpen: false, agentVisualizerClaimed: true, imagePixels: true } }, body)

const orrery = ($: Engine, args = '', isColorless = false) =>
  $.command.run({ command: 'orrery', args, presentation: { isColorless } } as never) as Promise<{ text?: string; isTextDisplayOnly?: true }>

const paneProps = (bodyColumns = 60, bodyRows = 40, placement = 'dock') => ({
  title: 'Agent Orrery',
  isFocused: false,
  bodyColumns,
  placement,
  scroll: { offset: 0, bodyRows },
  view: {},
})

const mount = ($: Engine, surface: 'terminal' | 'desktop' = 'terminal', columns = 60, rows = 40, placement = 'dock') =>
  $.ui.mount({ plugin: 'agent-orrery', surface, component: 'Pane', requestId: 'orrery', props: paneProps(columns, rows, placement) } as never)

const agent = (id: string, description = 'desc ' + id) => ({
  id, description, type: 'general-purpose', label: 'working', tokenCount: 10, startTime: 950_000, status: 'running',
  kind: 'local_agent', taskStatus: 'running', cwd: '/work/project', tokenSamples: [], hasRow: true,
})

ptest('/orrery opens the pane with no Node check and no bridge, and writes pane and the announce', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toBe('Agent Orrery is open.')
  expect(out.isTextDisplayOnly).toBe(true)
  expect(w.opens).toEqual(['orrery'])
  expect(w.runs.some((r) => r[0] === 'node')).toBe(false)
  expect(w.spawns).toEqual([])
  expect(w.lastSet('pane')?.value).toMatchObject({ open: true, mode: 'live', demoT0: null })
  expect(w.lastSet('agentVisualizer')).toEqual({
    shape: 'agent-visualizer-1',
    value: { title: 'Agent Orrery', command: 'orrery', openedAt: NOW, isAuto: false },
  })
  // The browser bridge is not wanted by the pane.
  expect(w.lastSet('bridge')).toBeUndefined()
})

ptest('the live pane polls the agents once a second and shows them', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  w.agents.push(agent('a1', 'scout the repo'))
  await orrery($)
  await w.clock.advance(1_000)
  const reads = w.agentReads()
  expect(reads).toBeGreaterThanOrEqual(1)
  await w.clock.advance(3_000)
  expect(w.agentReads()).toBeGreaterThanOrEqual(reads + 3)

  const ui = await mount($)
  expect((await ui.find({ type: 'Text', text: /AGENT ORRERY/ }))).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /scout the repo/ }))).toBeTruthy()
  await ui.unmount()
})

ptest('/orrery demo shows the demo agents and a raster on the terminal', async ($, on) => {
  engine(on)
  await $.session.start(START)
  const out = await orrery($, 'demo')
  expect(out.text).toContain('demo')
  const ui = await mount($, 'terminal', 60, 40)
  expect(await ui.find({ type: 'Text', text: /demo/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /main/ })).toBeTruthy()
  const raster = await ui.find({ type: 'Raster' } as never)
  expect(raster).toBeTruthy()
  await ui.unmount()
})

ptest('the loop blits the raster at the mounted size, and only while the pane shows', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  await orrery($, 'demo')
  const ui = await mount($, 'terminal', 60, 40)
  await w.clock.advance(800)
  expect(w.blits.length).toBeGreaterThan(3)
  const b = w.blits[0]!
  expect(b.requestId).toBe('orrery')
  expect(b.key).toBe('sky')
  // Twelve bytes a cell, padded base64.
  expect(b.cells!.length).toBe(Math.ceil((b.columns! * b.rows! * 12) / 3) * 4)

  // A hidden tab pauses the loop after the next once-a-second check.
  w.panes.get('orrery')!.isShown = false
  await w.clock.advance(1_000)
  const paused = w.blits.length
  await w.clock.advance(1_000)
  expect(w.blits.length).toBe(paused)
  await ui.unmount()
})

ptest('a refused blit stops the blits until the next render', async ($, on) => {
  const w = engine(on, { blitDeny: true })
  await $.session.start(START)
  await orrery($, 'demo')
  const ui = await mount($)
  await w.clock.advance(800)
  expect(w.blits.length).toBe(1)
  await ui.unmount()
  const again = await mount($)
  await w.clock.advance(160)
  expect(w.blits.length).toBe(2)
  await again.unmount()
})

test('the newest agent-visualizer open keeps the screen; a tie goes to the name that sorts first', () => {
  const other = (plugin: string, openedAt: number) => ({ plugin, title: 'Other', command: 'other', openedAt, isAuto: false })
  expect(yieldsTo(other('other-viz', NOW + 1), 'agent-orrery', NOW)).toBe(true)
  expect(yieldsTo(other('other-viz', NOW - 1), 'agent-orrery', NOW)).toBe(false)
  expect(yieldsTo(other('aa-viz', NOW), 'agent-orrery', NOW)).toBe(true)
  expect(yieldsTo(other('zz-viz', NOW), 'agent-orrery', NOW)).toBe(false)
})

test('only another plugin announce counts: not its own, and not another key or shape', () => {
  const announce = { title: 'Other View', command: 'other-view', openedAt: NOW, isAuto: false }
  expect(otherAnnounce({ plugin: 'other-viz', key: 'agentVisualizer', value: { shape: 'agent-visualizer-1', value: announce } }, 'agent-orrery'))
    .toMatchObject({ plugin: 'other-viz', openedAt: NOW })
  expect(otherAnnounce({ plugin: 'agent-orrery', key: 'agentVisualizer', value: { shape: 'agent-visualizer-1', value: announce } }, 'agent-orrery')).toBeNull()
  expect(otherAnnounce({ plugin: 'other-viz', key: 'board', value: { shape: 'agent-visualizer-1', value: announce } }, 'agent-orrery')).toBeNull()
  expect(otherAnnounce({ plugin: 'other-viz', key: 'agentVisualizer', value: { shape: 'other-1', value: announce } }, 'agent-orrery')).toBeNull()
})

ptest('the pane falls back to the text list on a surface with no Raster and under NO_COLOR', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await orrery($, 'demo')
  const desk = await mount($, 'desktop')
  expect(await desk.find({ type: 'Text', text: /main/ })).toBeTruthy()
  await desk.unmount()

  await orrery($, 'demo', true)
  const term = await mount($, 'terminal')
  expect(await term.find({ type: 'Raster' } as never)).toBeFalsy()
  expect(await term.find({ type: 'Text', text: /main/ })).toBeTruthy()
  await term.unmount()
})

ptest('a reload with the pane still up resumes it in the kept mode', async ($, on) => {
  const w = engine(on, {
    panesAtStart: ['orrery'],
    seed: {
      pane: { shape: 'pane-3', value: { open: true, mode: 'demo', demoT0: NOW - 60_000, colorless: false } },
      startup: { shape: 'startup-1', value: { phase: 'done', at: NOW - 60_000, off: [], claimers: [], open: false } },
    },
  })
  await $.session.start(START)
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /demo/ })).toBeTruthy()
  await w.clock.advance(400)
  expect(w.blits.length).toBeGreaterThan(0)
  // A demo pane reads no live data.
  expect(w.agentReads()).toBe(0)
  await ui.unmount()
})

ptest('a start with a kept record but no pane writes the record closed', async ($, on) => {
  const w = engine(on, { seed: { pane: { shape: 'pane-3', value: { open: true, mode: 'live', demoT0: null, colorless: false } } } })
  await $.session.start(START)
  expect(w.lastSet('pane')?.value).toMatchObject({ open: false })
  expect(w.opens).toEqual([])
})

test('with auto-open on, the pane opens by itself at session start', { options: { agentVisualizerAutoOpen: true, agentVisualizerClaimed: true } }, async ($, on) => {
  const w = engine(on, { rows: [{ key: 'agent-orrery.agentVisualizerAutoOpen', value: true }] })
  await $.session.start(START)
  await w.clock.advance(10)
  expect(w.opens).toEqual(['orrery'])
  expect(w.lastSet('agentVisualizer')?.value).toMatchObject({ isAuto: true })
  expect(w.lastSet('pane')?.value).toMatchObject({ open: true, mode: 'live', demoT0: null })
})

ptest('with auto-open off, the pane stays shut at session start', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  await w.clock.advance(1_000)
  expect(w.opens).toEqual([])
})

test('the first session after an install turns auto-open off in the other agent visualizers', { options: { agentVisualizerAutoOpen: true, agentVisualizerClaimed: false } }, async ($, on) => {
  const w = engine(on, {
    rows: [
      { key: 'agent-orrery.agentVisualizerAutoOpen', value: true },
      { key: 'other-viz.agentVisualizerAutoOpen', value: true },
    ],
  })
  await $.session.start(START)
  // The claim settles a second later (the engine reloads the plugin between; the kit does not).
  await w.clock.advance(2_000)
  expect(w.configSets).toContainEqual({ key: 'other-viz.agentVisualizerAutoOpen', value: false })
  expect(w.configSets).toContainEqual({ key: 'agent-orrery.agentVisualizerClaimed', value: true })
  expect(w.toasts.some((t) => t.includes('other-viz'))).toBe(true)
  expect(w.opens).toEqual(['orrery'])
})

ptest('/orrery auto off and auto on set the /config row', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  const off = await orrery($, 'auto off')
  expect(off.text).toContain('no longer opens')
  expect(w.configSets).toContainEqual({ key: 'agent-orrery.agentVisualizerAutoOpen', value: false })
  await orrery($, 'auto on')
  expect(w.configSets).toContainEqual({ key: 'agent-orrery.agentVisualizerAutoOpen', value: true })
  expect(w.opens).toEqual([])
})

test('when a double claim leaves every visualizer off, the name that sorts first turns itself back on', { options: { agentVisualizerAutoOpen: false, agentVisualizerClaimed: false } }, async ($, on) => {
  const w = engine(on, {
    rows: [
      { key: 'agent-orrery.agentVisualizerAutoOpen', value: false },
      { key: 'other-viz.agentVisualizerAutoOpen', value: false },
    ],
  })
  await $.session.start(START)
  await w.clock.advance(2_000)
  expect(w.configSets).toContainEqual({ key: 'agent-orrery.agentVisualizerAutoOpen', value: true })
  expect(w.opens).toEqual(['orrery'])
  // The start-up record is done, and its open was taken.
  expect(w.lastSet('startup')?.value).toMatchObject({ phase: 'done', open: false })
  expect(w.lastSet('agentVisualizerClaim')?.shape).toBe('agent-visualizer-claim-1')
})

test('a plugin reload after the start-up does not open a closed pane again', { options: { agentVisualizerAutoOpen: true, agentVisualizerClaimed: true } }, async ($, on) => {
  const w = engine(on, {
    rows: [{ key: 'agent-orrery.agentVisualizerAutoOpen', value: true }],
    seed: { startup: { shape: 'startup-1', value: { phase: 'done', at: NOW - 60_000, off: [], claimers: [], open: false } } },
  })
  await $.session.start(START)
  await w.clock.advance(2_000)
  expect(w.opens).toEqual([])
})

ptest('a refused blit asks for a new render within a second', async ($, on) => {
  const w = engine(on, { blitDeny: true })
  await $.session.start(START)
  await orrery($, 'demo')
  const ui = await mount($)
  const before = w.invalidations()
  await w.clock.advance(1_100)
  expect(w.invalidations()).toBeGreaterThan(before)
  await ui.unmount()
})

ptest('a pane opened under NO_COLOR keeps the list-only view after a reload', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  await orrery($, 'demo', true)
  expect(w.lastSet('pane')?.value).toMatchObject({ open: true, colorless: true })
})

ptest('a render on a surface with no Raster does not stop the terminal blits', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  await orrery($, 'demo')
  const term = await mount($, 'terminal')
  const desk = await mount($, 'desktop')
  const before = w.blits.length
  await w.clock.advance(800)
  expect(w.blits.length).toBeGreaterThan(before)
  await desk.unmount()
  await term.unmount()
})

ptest('a switch from live to demo lets the poll stop when no bridge needs it', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  await orrery($)
  await w.clock.advance(2_000)
  await orrery($, 'demo')
  const reads = w.agentReads()
  await w.clock.advance(3_000)
  expect(w.agentReads()).toBe(reads)
})

ptest('an open the engine has not placed yet announces only when it is placed', async ($, on) => {
  const w = engine(on, { unplaced: true })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toContain('too narrow')
  expect(w.lastSet('agentVisualizer')).toBeUndefined()
  w.panes.get('orrery')!.isPlaced = true
  w.panes.get('orrery')!.isShown = true
  await w.clock.advance(1_100)
  expect(w.lastSet('agentVisualizer')?.value).toMatchObject({ title: 'Agent Orrery', isAuto: false })
})

const PNG_B64 = 'iVBORw0KGgo'

itest('a terminal that takes the probe gets the picture as a PNG Image', async ($, on) => {
  const w = engine(on)
  await $.session.start(START)
  await orrery($, 'demo')
  const first = await mount($, 'terminal', 60, 40)
  expect(await first.find({ type: 'Raster' } as never)).toBeTruthy()
  await w.clock.advance(300)
  expect(w.blits.some((b) => b.key === 'image-probe')).toBe(true)
  await first.unmount()

  const ui = await mount($, 'terminal', 60, 40)
  expect(await ui.find({ type: 'Raster' } as never)).toBeFalsy()
  expect(await ui.find({ type: 'Image', key: 'sky-image' } as never)).toBeTruthy()
  const before = w.blits.length
  await w.clock.advance(800)
  const frames = w.blits.slice(before).filter((b) => b.key === 'sky-image')
  expect(frames.length).toBeGreaterThan(2)
  expect(frames[0]!.source?.png?.startsWith(PNG_B64)).toBe(true)
  // The blit names the mounted size, so a stale frame after a resize is refused.
  expect(frames[0]!.columns).toBeGreaterThan(0)
  await ui.unmount()
})

itest('a terminal that refuses the probe keeps the cells', async ($, on) => {
  const w = engine(on, { denyKeys: ['image-probe'] })
  await $.session.start(START)
  await orrery($, 'demo')
  const first = await mount($)
  await w.clock.advance(2_500)
  expect(w.blits.filter((b) => b.key === 'image-probe').length).toBeGreaterThan(1)
  await first.unmount()
  const ui = await mount($)
  expect(await ui.find({ type: 'Raster' } as never)).toBeTruthy()
  expect(await ui.find({ type: 'Image', key: 'sky-image' } as never)).toBeFalsy()
  await ui.unmount()
})

itest('image frames refused twice after a mount go back to cells', async ($, on) => {
  const w = engine(on, { denyKeys: ['sky-image'] })
  await $.session.start(START)
  await orrery($, 'demo')
  const probe = await mount($)
  await w.clock.advance(300)
  await probe.unmount()
  for (let k = 0; k < 2; k++) {
    const ui = await mount($)
    expect(await ui.find({ type: 'Image', key: 'sky-image' } as never)).toBeTruthy()
    await w.clock.advance(400)
    await ui.unmount()
  }
  const ui = await mount($)
  expect(await ui.find({ type: 'Raster' } as never)).toBeTruthy()
  expect(await ui.find({ type: 'Image', key: 'sky-image' } as never)).toBeFalsy()
  await ui.unmount()
})

itest('tmux holding images back gives one hint and keeps the cells', async ($, on) => {
  const w = engine(on, { denyKeys: ['image-probe'], denyFix: 'tmux-passthrough' })
  await $.session.start(START)
  await orrery($, 'demo')
  const ui = await mount($)
  await w.clock.advance(3_000)
  expect(w.toasts.filter((t) => t.includes('tmux')).length).toBe(1)
  expect(await ui.find({ type: 'Raster' } as never)).toBeTruthy()
  await ui.unmount()
})

itest('each probe blit sends a source other than the one the probe shows', async ($, on) => {
  const w = engine(on, { denyKeys: ['image-probe'] })
  await $.session.start(START)
  await orrery($, 'demo')
  const ui = await mount($)
  const shown = ((await ui.find({ type: 'Image', key: 'image-probe' } as never)) as unknown as { props: { source: { rgba: string } } }).props.source.rgba
  await w.clock.advance(2_500)
  const sent = w.blits.filter((b) => b.key === 'image-probe').map((b) => b.source?.rgba)
  expect(sent.length).toBeGreaterThan(1)
  // Refused probes leave the shown source as it was, so each one sends the other source.
  for (const s of sent) expect(s).not.toBe(shown)
  await ui.unmount()
})

itest('a new /orrery probes again at once, after a long run of refused probes', async ($, on) => {
  const deny = ['image-probe']
  const w = engine(on, { denyKeys: deny })
  await $.session.start(START)
  await orrery($, 'demo')
  const first = await mount($)
  // Five seconds of refused probes: the last probe is at a high frame count.
  await w.clock.advance(5_000)
  await first.unmount()

  // tmux passthrough turned on, say: the next probe is taken.
  deny.length = 0
  await orrery($, 'live')
  const before = w.blits.filter((b) => b.key === 'image-probe').length
  const again = await mount($)
  await w.clock.advance(1_200)
  expect(w.blits.filter((b) => b.key === 'image-probe').length).toBeGreaterThan(before)
  await again.unmount()
  const ui = await mount($)
  expect(await ui.find({ type: 'Image', key: 'sky-image' } as never)).toBeTruthy()
  await ui.unmount()
})
