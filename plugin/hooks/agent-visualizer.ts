// The agent-visualizer protocol: one view of this kind opens at the start of a session.
//
// An agent visualizer is a plugin that shows the session's agents in a view of its own. Each
// one keeps a copy of this file, so no plugin depends on another and none names another. A
// plugin is of this kind when:
//
//   - its plugin.json `keywords` has "agent-visualizer";
//   - its `userConfig` has the boolean `agentVisualizerAutoOpen` (default true): open the
//     view at the start of each session;
//   - its `userConfig` has the boolean `agentVisualizerClaimed` (default false), hidden
//     from /config: whether this install already turned the others off;
//   - it writes its own state key `agentVisualizer` (shape `agent-visualizer-1`) each time
//     its view opens, and its own state key `agentVisualizerClaim` (shape
//     `agent-visualizer-claim-1`) when it claims;
//   - it hooks `state.set` with the matchers `{ key: 'agentVisualizer' }` and
//     `{ key: 'agentVisualizerClaim' }`, which hear every plugin's write of that key.
//
// The rules:
//
//   1. Install: the first interactive session after an install (`agentVisualizerClaimed`
//      false) turns `agentVisualizerAutoOpen` off in every other agent visualizer, then
//      sets its own `agentVisualizerClaimed`. A moment later, if no agent visualizer opens
//      at start any more (two installs turned each other off), the claimer whose name sorts
//      first turns itself back on. Uninstall clears both fields, so a reinstall claims
//      again. An update of an install that predates the fields also claims once.
//   2. `/<command> auto on` turns the others off and this one on; `auto off` turns this one
//      off. Both are kept in settings.json for later sessions.
//   3. Safety: when another agent visualizer opens its view later than this one did, this
//      one closes its own and says so in a toast. At the same moment, the plugin whose name
//      sorts first stays open, so two opens never close both views.
//
// The engine facts the code is built on (Claude Code 2.1.332):
//
//   - At `session.start`, `$.config.list()` has no plugin rows yet; they come a moment later.
//   - A `$.config.set` on a plugin's own row reloads that plugin, and `session.start` runs
//     again. Module variables start over and `$.state` stays. The old copy runs on until its
//     in-flight hooks settle, so old and new copies can both act: every step of the start-up
//     is a compare-and-set on one state record, and only one copy wins it.
//   - `$.ui.panes()` is the engine's record of the plugin's open panes; it outlives a reload.

import type { EngineInterface } from 'claude-code'

export const AUTO_FIELD = 'agentVisualizerAutoOpen'
export const CLAIM_FIELD = 'agentVisualizerClaimed'
export const STATE_KEY = 'agentVisualizer'
export const SHAPE = 'agent-visualizer-1'
export const CLAIM_KEY = 'agentVisualizerClaim'
export const CLAIM_SHAPE = 'agent-visualizer-claim-1'
export const KEYWORD = 'agent-visualizer'

/** How long a claimer waits for the other claimers' writes before it settles. */
export const SETTLE_MS = 1000
/** A claim that has not moved on for this long belongs to a copy that is gone. */
export const STALE_MS = 3000

/** What a plugin writes under its own `agentVisualizer` key when its view opens. */
export type Announce = {
  /** The name people know it by, for the other plugins' toasts. */
  title: string
  /** The command that opens it, without the slash. */
  command: string
  /** Epoch ms. */
  openedAt: number
  /** True when the view opened by itself at session start. */
  isAuto: boolean
}

/** What a plugin writes under its own `agentVisualizerClaim` key when it claims. */
export type ClaimNote = { at: number }

/**
 * The session's start-up, in the plugin's own $.state (one record, compare-and-set only).
 * `none` → `claiming` → `settling` → `done`; a claimed install goes from `none` to `done`.
 */
export type Startup = {
  phase: 'none' | 'claiming' | 'settling' | 'done'
  /** Epoch ms of the last phase change. */
  at: number
  /** The plugins this claim turned off. */
  off: string[]
  /** The other plugins heard claiming in this session. */
  claimers: string[]
  /** Set with `done`: open the view by itself. Taken once, by `takeOpen`. */
  open: boolean
}

export const EMPTY_STARTUP: Startup = { phase: 'none', at: 0, off: [], claimers: [], open: false }

/** The plugin's own record, which only it can name (state references are literals). */
export type StartupStore = {
  read: () => Promise<{ value: Startup; version: number }>
  /** Writes only while the record stands at `ifVersion`; false when another write beat it. */
  write: (value: Startup, ifVersion: number) => Promise<boolean>
  /** Writes this plugin's `agentVisualizerClaim`. */
  noteClaim: (at: number) => Promise<void>
}

type Row = { key: string; value: unknown; label?: string }

const pluginOf = (key: string): string => key.slice(0, key.lastIndexOf('.'))

const ownAuto = (rows: readonly Row[], self: string): boolean =>
  rows.find(r => r.key === `${self}.${AUTO_FIELD}`)?.value === true

/** The other plugins' auto-open rows. */
export const otherAutoRows = (rows: readonly Row[], self: string): Row[] =>
  rows.filter(r => r.key.endsWith(`.${AUTO_FIELD}`) && pluginOf(r.key) !== self)

function toast($: EngineInterface, text: string): void {
  try {
    $.ui.toast(text, { timeoutMs: 10000 })
  } catch (error) {
    $.ui.log(String(error), { to: 'debug' })
  }
}

async function now($: EngineInterface): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return 0
  }
}

/**
 * The /config rows, once the plugins' own rows are in. At `session.start` they are not yet:
 * the first try a moment later usually has them. Resolves null when this plugin's row never
 * shows (a run with no /config menu).
 */
export async function rowsWhenReady($: EngineInterface, self: string, tries = 40, waitMs = 250): Promise<Row[] | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const rows = (await $.config.list()) as unknown as Row[]
      if (rows.some(r => r.key === `${self}.${AUTO_FIELD}`)) return rows
    } catch {
      // not ready, or no menu here: try again
    }
    await $.clock.sleep(waitMs)
  }
  return null
}

/** Sets each other agent visualizer that opens at start to stay shut. Returns their names. */
export async function turnOthersOff($: EngineInterface, rows: readonly Row[], self: string): Promise<string[]> {
  const off: string[] = []
  for (const row of otherAutoRows(rows, self)) {
    if (row.value !== true) continue
    try {
      const res = await $.config.set({ key: row.key, value: false })
      if (res.deny === undefined) off.push(pluginOf(row.key))
      else $.ui.log(`${self}: did not turn off ${row.key}: ${res.deny}`, { to: 'debug' })
    } catch (error) {
      $.ui.log(`${self}: did not turn off ${row.key}: ${String(error)}`, { to: 'debug' })
    }
  }
  return off
}

/** Writes this plugin's own row. True when it landed. Own-row writes reload the plugin. */
async function setOwn($: EngineInterface, self: string, field: string, value: boolean): Promise<boolean> {
  try {
    const res = await $.config.set({ key: `${self}.${field}`, value })
    if (res.deny === undefined) return true
    $.ui.log(`${self}: did not set ${field}: ${res.deny}`, { to: 'debug' })
  } catch (error) {
    $.ui.log(`${self}: did not set ${field}: ${String(error)}`, { to: 'debug' })
  }
  return false
}

const list = (names: readonly string[]): string => names.join(', ')

/**
 * The start-up of an interactive session. Call it from a timer after `session.start` (the
 * rows are not in yet at `session.start`), in every copy: a phase another copy already
 * holds is left to it. It ends with the record at `done`; `takeOpen` then says whether to
 * open. `fallback` is the auto-open value the plugin loaded with, for a run with no rows.
 */
export async function startUp(
  $: EngineInterface,
  self: string,
  title: string,
  command: string,
  isClaimed: boolean,
  fallback: boolean,
  store: StartupStore,
): Promise<void> {
  for (let step = 0; step < 40; step++) {
    const { value: s, version } = await store.read()
    const t = await now($)
    if (s.phase === 'done') return
    if (s.phase === 'none') {
      const rows = await rowsWhenReady($, self)
      if (rows === null) {
        await store.write({ ...s, phase: 'done', at: t, open: fallback }, version)
        return
      }
      if (isClaimed) {
        await store.write({ ...s, phase: 'done', at: t, open: ownAuto(rows, self) }, version)
        return
      }
      if (!(await store.write({ ...s, phase: 'claiming', at: t }, version))) continue
      await claim($, self, rows, store)
      continue
    }
    if (s.phase === 'claiming') {
      // Another copy claims. Take over only when it has stopped moving.
      if (t - s.at < STALE_MS) {
        await $.clock.sleep(250)
        continue
      }
      if (!(await store.write({ ...s, at: t }, version))) continue
      const rows = await rowsWhenReady($, self)
      if (rows === null) continue
      await claim($, self, rows, store)
      continue
    }
    // settling: wait out the window, then one copy decides.
    const wait = s.at + SETTLE_MS - t
    if (wait > 0) {
      await $.clock.sleep(Math.min(wait, 250))
      continue
    }
    await settle($, self, title, command, s, version, store)
    return
  }
}

/** Turns the others off, notes the claim, and moves the record to `settling`. */
async function claim($: EngineInterface, self: string, rows: readonly Row[], store: StartupStore): Promise<void> {
  try {
    await store.noteClaim(await now($))
  } catch (error) {
    $.ui.log(`${self}: claim note: ${String(error)}`, { to: 'debug' })
  }
  const off = await turnOthersOff($, rows, self)
  const { value: s, version } = await store.read()
  if (s.phase !== 'claiming') return
  if (!(await store.write({ ...s, phase: 'settling', at: await now($), off: [...new Set([...s.off, ...off])] }, version))) return
  // Last, because it reloads this plugin: the reloaded copy finds the record at `settling`.
  await setOwn($, self, CLAIM_FIELD, true)
}

/**
 * Decides whether this claimer opens at start. When some agent visualizer still opens at
 * start, the rows stand. When none does, the claimer whose name sorts first turns itself on:
 * every claimer sees the same claimers, so one alone acts.
 */
async function settle(
  $: EngineInterface,
  self: string,
  title: string,
  command: string,
  s: Startup,
  version: number,
  store: StartupStore,
): Promise<void> {
  const rows = (await $.config.list().catch(() => null)) as unknown as Row[] | null
  if (rows === null) {
    await store.write({ ...s, phase: 'done', at: await now($), open: false }, version)
    return
  }
  const autoRows = rows.filter(r => r.key.endsWith(`.${AUTO_FIELD}`))
  let open = ownAuto(rows, self)
  let needsOwnWrite = false
  if (!autoRows.some(r => r.value === true)) {
    open = [self, ...s.claimers].sort()[0] === self
    needsOwnWrite = open
  }
  if (!(await store.write({ ...s, phase: 'done', at: await now($), open }, version))) return
  if (open && s.off.length > 0) {
    toast(
      $,
      `${title} now opens at the start of each session. Turned that off for: ${list(s.off)}. `
        + `Only one agent visualizer opens at start. /${command} auto off stops ${title}; `
        + `turn another back on with its own auto on.`,
    )
  }
  // Last, because it reloads this plugin; the record already says to open.
  if (needsOwnWrite) await setOwn($, self, AUTO_FIELD, true)
}

/** True once per session, for the one copy that opens the view the start-up decided on. */
export async function takeOpen(store: StartupStore): Promise<boolean> {
  for (let i = 0; i < 5; i++) {
    const { value: s, version } = await store.read()
    if (s.phase !== 'done' || !s.open) return false
    if (await store.write({ ...s, open: false }, version)) return true
  }
  return false
}

/** True once the start-up of this session is over: a reload then leaves the view alone. */
export async function isStartedUp(store: StartupStore): Promise<boolean> {
  return (await store.read()).value.phase === 'done'
}

/** Records another plugin's claim, heard through its `agentVisualizerClaim` write. */
export async function noteClaimer(store: StartupStore, plugin: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const { value: s, version } = await store.read()
    if (s.claimers.includes(plugin)) return
    if (await store.write({ ...s, claimers: [...s.claimers, plugin] }, version)) return
  }
}

/** `/<command> auto on|off`: the answer to show, or null when the words are not about auto. */
export async function autoCommand(
  $: EngineInterface,
  self: string,
  title: string,
  command: string,
  word: string | undefined,
  arg: string | undefined,
): Promise<string | null> {
  if (word?.toLowerCase() !== 'auto') return null
  const choice = arg?.toLowerCase()
  if (choice !== 'on' && choice !== 'off') {
    return `/${command} auto on: ${title} opens at the start of each session (and the other agent visualizers do not). /${command} auto off: it opens only when you type /${command}.`
  }
  if (choice === 'off') {
    // The own-row write reloads this plugin, so it comes last.
    const isSet = await setOwn($, self, AUTO_FIELD, false)
    return isSet
      ? `${title} no longer opens at the start of a session. /${command} opens it; /${command} auto on turns it back on.`
      : 'Did not change it: the setting is locked or a hook refused it.'
  }
  const rows = (await $.config.list().catch(() => [])) as unknown as Row[]
  const off = await turnOthersOff($, rows, self)
  const answer = `${title} opens at the start of each session, from the next one.`
    + (off.length > 0 ? ` Turned that off for: ${list(off)}.` : '')
  // Last, because it reloads this plugin.
  const isSet = await setOwn($, self, AUTO_FIELD, true)
  return isSet ? answer : 'Did not change it: the setting is locked or a hook refused it.'
}

/** The announce another plugin wrote, from a `state.set` event; null for any other write. */
export const otherAnnounce = (e: unknown, self: string): (Announce & { plugin: string }) | null => {
  const w = e as { plugin?: unknown; key?: unknown; value?: { shape?: unknown; value?: Partial<Announce> } }
  if (w.key !== STATE_KEY || typeof w.plugin !== 'string' || w.plugin === self) return null
  if (w.value?.shape !== SHAPE) return null
  const v = w.value.value ?? {}
  return {
    plugin: w.plugin,
    title: typeof v.title === 'string' ? v.title : w.plugin,
    command: typeof v.command === 'string' ? v.command : '',
    openedAt: typeof v.openedAt === 'number' ? v.openedAt : 0,
    isAuto: v.isAuto === true,
  }
}

/** The name of another plugin that claimed, from a `state.set` event; null otherwise. */
export const otherClaimer = (e: unknown, self: string): string | null => {
  const w = e as { plugin?: unknown; key?: unknown; value?: { shape?: unknown } }
  if (w.key !== CLAIM_KEY || typeof w.plugin !== 'string' || w.plugin === self) return null
  return w.value?.shape === CLAIM_SHAPE ? w.plugin : null
}

/**
 * Whether this view closes for the other's announce: the later open wins, and at the same
 * moment the plugin whose name sorts first stays open.
 */
export const yieldsTo = (other: Announce & { plugin: string }, self: string, ownOpenedAt: number): boolean =>
  other.openedAt > ownOpenedAt || (other.openedAt === ownOpenedAt && other.plugin < self)

/** The toast for a view that just closed because another one opened. */
export const stepAsideText = (title: string, command: string, other: Announce, wasAuto: boolean): string =>
  `Closed ${title}: ${other.title} opened, and only one agent visualizer shows at a time. /${command} opens ${title} again.`
    + (other.isAuto && wasAuto && other.command
      ? ` Both open at session start: /${command} auto off or /${other.command} auto off stops one.`
      : '')

/** A `config.describe` hook's answer that keeps the claim row out of /config. */
export const hideClaimRow = (e: { label: string; description?: string }) => ({
  label: e.label,
  ...(e.description === undefined ? {} : { description: e.description }),
  isHidden: true,
})
