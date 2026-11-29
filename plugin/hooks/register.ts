// The hooks module of Agent Orrery. It registers /orrery (the pane) and /orrery-in-browser, starts the bridge child,
// reads the agent data every second and sends snapshots to the bridge over its Unix socket.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookStream, ProcessSpawnChunk, ProcessSpawnResult, Register, Timer } from 'claude-code'

import { emptySession } from '../contract/snapshot'
import type { Snapshot } from '../contract/snapshot'
import type { BridgeState, MainState } from '../types'
import { LineBuffer } from './lines'
import { AUTO_FIELD, autoCommand, CLAIM_FIELD, EMPTY_STARTUP, hideClaimRow, isStartedUp, noteClaimer, otherClaimer, type StartupStore, startUp, takeOpen } from './agent-visualizer'
import { COMMAND, openPane, PANE, paneClear, paneTakeSnapshot, paneWantsLive, PLUGIN, registerPane, resumePane, TITLE } from './pane'
import { buildSnapshot, emptyTracker, sameContent } from './snapshot'
import type { EngineAgent } from './snapshot'

// Change a shape tag when the fields of its value change. A value with another tag reads as new.
const bridgeAtom = atom({ plugin: 'agent-orrery', key: 'bridge' } as const,
  { wanted: false, id: null, port: null, socket: null, secret: null } as BridgeState, { shape: 'bridge-1' })
const STARTUP = { plugin: 'agent-orrery', key: 'startup' } as const
const CLAIM_NOTE = { plugin: 'agent-orrery', key: 'agentVisualizerClaim' } as const

/** The session's agent-visualizer start-up record (hooks/agent-visualizer.ts), compare-and-set only. */
const storeFor = ($: EngineInterface): StartupStore => ({
  read: async () => {
    const { value, version } = await $.state.get(STARTUP)
    return { value: value?.shape === 'startup-1' ? value.value : EMPTY_STARTUP, version }
  },
  write: async (value, ifVersion) => (await $.state.set(STARTUP, { shape: 'startup-1', value }, { ifVersion })).isSet,
  noteClaim: async at => {
    await $.state.set(CLAIM_NOTE, { shape: 'agent-visualizer-claim-1', value: { at } })
  },
})

const mainAtom = atom({ plugin: 'agent-orrery', key: 'main' } as const,
  { model: null, effort: null } as MainState, { shape: 'main-1' })

const READY_MS = 5_000
const POLL_MS = 1_000
const RESEND_MS = 5_000
const STOP_MS = 3_000
const POST_MS = 3_000
const REDIRECT_MS = 30_000
const SOCKET_MAX = 100
const TAIL_MAX = 2_000
const NODE_MIN = 22
/** A pair code is base64url text. Anything else does not go into the redirect file. */
const CODE_RE = /^[A-Za-z0-9_-]{8,128}$/
const NODE_TEXT = `Agent Orrery needs Node ${NODE_MIN} or later on PATH.`

/**
 * The bridge that runs. peerCheck is true when the bridge accepts /pair only from this user
 * (Linux with a readable /proc/net/tcp). It stays in memory: the bridge says it on each start.
 */
type Up = { port: number; socket: string; peerCheck: boolean }
type Ready = Up & { rotated: boolean }
type Child = { stream: HookStream<ProcessSpawnChunk, ProcessSpawnResult>; ended: Promise<void> }

/**
 * What the module keeps. A reload starts it over. $.state keeps the rest.
 * $.state is per session, and /clear starts a new session. The module and its bridge
 * stay, so the module keeps its own copy of the bridge record to write into the new session.
 */
const S = {
  up: null as Up | null,
  /** The record of the bridge that runs. It is set with S.up and is null when S.up is null. */
  record: null as BridgeState | null,
  starting: null as Promise<Up> | null,
  child: null as Child | null,
  poll: null as Timer | null,
  tracker: emptyTracker(),
  last: null as Snapshot | null,
  lastPostAt: 0,
  publishing: null as Promise<void> | null,
  /** The redirect file that holds the pairing URL, and the timer that deletes it. */
  redirect: null as { path: string; timer: Timer } | null,
}

/** The bridge answered, but not with 2xx. The bridge is still up. */
class BridgeAnswer extends Error {
  constructor(readonly status: number) {
    super(`the bridge answered ${status}`)
  }
}

function hex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, '0')).join('')
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function hasNode($: EngineInterface): Promise<boolean> {
  try {
    const { exitCode, stdout } = await $.process.run(['node', '--version'])
    const major = /^v(\d+)\./.exec(stdout.trim())?.[1]
    return exitCode === 0 && major !== undefined && Number(major) >= NODE_MIN
  } catch {
    return false
  }
}

async function run($: EngineInterface, argv: string[]): Promise<string> {
  const { exitCode, stdout, stderr } = await $.process.run(argv)
  if (exitCode !== 0) throw new Error(`${argv[0]} failed: ${stderr.trim()}`)
  return stdout
}

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/'))

/**
 * Make the private socket folder. Use a private temp folder when the path is too long.
 * A temp folder from an earlier start is used again while it is there, so starts do not leave folders.
 */
async function socketFor($: EngineInterface, data: string | undefined, id: string, saved: string | null): Promise<string> {
  if (!data) throw new Error('the plugin data folder is not known')
  const dir = `${data}/run`
  await run($, ['mkdir', '-p', dir])
  await run($, ['chmod', '700', dir])
  const path = `${dir}/${id}.sock`
  if (new TextEncoder().encode(path).length <= SOCKET_MAX) return path
  if (saved !== null && folderOf(saved) !== dir) {
    const old = folderOf(saved)
    // Use it again only when it is a real folder (not a link) that this user owns.
    const check = await $.process.run(['sh', '-c', 'test -d "$1" && test ! -h "$1" && test -O "$1"', '_', old]).catch(() => null)
    if (check?.exitCode === 0) {
      await run($, ['chmod', '700', old])
      return `${old}/${id}.sock`
    }
  }
  // mktemp -d makes the folder with mode 0700.
  const tmp = (await run($, ['mktemp', '-d'])).trim()
  return `${tmp}/${id}.sock`
}

function parseReady(line: string): Ready | null {
  try {
    const v = JSON.parse(line) as Partial<Ready>
    if (typeof v.port !== 'number' || typeof v.socket !== 'string') return null
    return { port: v.port, socket: v.socket, rotated: v.rotated === true, peerCheck: v.peerCheck === true }
  } catch {
    return null
  }
}

/** The redirect file sits next to the socket, in the same private folder. */
const redirectFor = (socket: string): string => socket.replace(/\.sock$/, '') + '.html'

/** Delete the redirect file, if there is one. A failure is ignored: the code in it stops working after 60 s. */
async function removeRedirect($: EngineInterface): Promise<void> {
  const redirect = S.redirect
  S.redirect = null
  if (redirect === null) return
  redirect.timer.cancel()
  try {
    await $.process.run(['rm', '-f', redirect.path])
  } catch {
    // The file stays. Only this user can read it.
  }
}

/**
 * Write a small HTML file that sends the browser to the URL with the pairing code.
 * The opener then gets only the file path: other local users can read process arguments.
 * The file is in the bridge's private folder, has mode 0600, and is deleted after 30 s.
 */
async function writeRedirect($: EngineInterface, socket: string, url: string): Promise<string | null> {
  await removeRedirect($)
  const path = redirectFor(socket)
  const html = '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    `<meta http-equiv="refresh" content="0;url=${url}"><title>Agent Orrery</title>` +
    `<script>location.replace(${JSON.stringify(url)})</script>\n`
  try {
    // umask 077 gives mode 0600. set -C refuses a file that is there. The URL goes on stdin only.
    const { exitCode } = await $.process.run(['sh', '-c', 'umask 077; rm -f "$1"; set -C; cat > "$1"', '_', path], { stdin: html })
    if (exitCode !== 0) return null
  } catch {
    return null
  }
  S.redirect = { path, timer: $.clock.after(REDIRECT_MS, () => void removeRedirect($)) }
  return path
}

/** Stop the child and wait until its stream ends, for 3 s at most. */
async function stopChild($: EngineInterface): Promise<void> {
  const child = S.child
  S.child = null
  await removeRedirect($)
  if (child === null) return
  try {
    await child.stream.return(undefined as never)
  } catch {
    // The stream ended already.
  }
  await Promise.race([child.ended, new Promise<void>(r => $.clock.after(STOP_MS, r))])
}

/** Start the poll if it does not run. The live pane and the bridge both read it. */
function ensurePoll($: EngineInterface): void {
  if (S.poll === null) S.poll = $.clock.every(POLL_MS, () => void tick($))
}

/** Stop the poll when nothing reads it: no bridge and no live pane. */
function pollIdle(): void {
  if (S.up !== null || paneWantsLive()) return
  S.poll?.cancel()
  S.poll = null
}

/** The bridge is gone, or must not be used. A later /orrery-in-browser starts it again. */
function markDown(): void {
  S.up = null
  S.record = null
  // A new bridge gets its first snapshot at once.
  S.last = null
  S.lastPostAt = 0
  pollIdle()
}

/** Spawn one bridge. Resolve on its ready line. Reject after 5 s or when it exits first. */
function spawnBridge($: EngineInterface, env: Record<string, string>, socket: string, secret: string, port: number | null): Promise<Ready> {
  const root = $.plugin.root
  const argv = [
    'node', `${root}/bridge/server.mjs`, '--socket', socket, '--dist', `${root}/web/dist`,
    ...(env.CLAUDE_PID ? ['--parent-pid', env.CLAUDE_PID] : []),
    ...(port ? ['--port', String(port)] : []),
  ]
  // The secret goes on standard input only. Other users can read process arguments.
  const stream = $.process.spawn({ argv, cwd: root, env, input: JSON.stringify({ secret }) + '\n' })
  return new Promise<Ready>((resolve, reject) => {
    let isSettled = false
    let tail = ''
    const lines = new LineBuffer()
    const child: Child = { stream, ended: Promise.resolve() }
    const timer = $.clock.after(READY_MS, () => {
      if (isSettled) return
      isSettled = true
      reject(new Error(`it did not get ready in ${READY_MS / 1000} s`))
      if (S.child === child) void stopChild($)
    })
    child.ended = (async () => {
      try {
        for await (const piece of stream) {
          if (piece.stream === 'stderr') {
            tail = (tail + piece.text).slice(-TAIL_MAX)
            $.ui.log(piece.text, { to: 'debug' })
            continue
          }
          for (const line of lines.push(piece.text)) {
            if (isSettled) continue
            const ready = parseReady(line)
            if (ready === null) continue
            isSettled = true
            timer.cancel()
            resolve(ready)
          }
        }
      } catch (err) {
        tail = tail || message(err)
      }
      if (!isSettled) {
        isSettled = true
        timer.cancel()
        reject(new Error(`it stopped before it was ready${tail.trim() ? `: ${tail.trim()}` : ''}`))
      } else if (S.child === child) {
        // The bridge exited on its own, after it was ready.
        S.child = null
        markDown()
        await removeRedirect($)
      }
    })()
    S.child = child
  })
}

async function startBridge($: EngineInterface): Promise<{ up: Up; record: BridgeState }> {
  const saved = await read($, bridgeAtom)
  const env = await $.process.hookEnv()
  const id = saved.id ?? hex(4)
  const socket = await socketFor($, env.CLAUDE_PLUGIN_DATA, id, saved.socket)
  let secret = saved.secret ?? hex(32)
  await update($, bridgeAtom, b => ({ ...b, id, secret }))
  // A reload loses S.redirect, so delete the file of an earlier bridge here. A failure is ignored.
  await $.process.run(['rm', '-f', redirectFor(socket)]).catch(() => null)
  let ready = await spawnBridge($, env, socket, secret, saved.port)
  if (ready.rotated) {
    // A new port gets a new secret, so old tickets stop working. The running
    // bridge has the old secret, so start it again with the new one on the new port.
    secret = hex(32)
    await update($, bridgeAtom, b => ({ ...b, port: ready.port, secret }))
    await stopChild($)
    ready = await spawnBridge($, env, socket, secret, ready.port)
  }
  const up = { port: ready.port, socket: ready.socket, peerCheck: ready.peerCheck }
  await update($, bridgeAtom, b => ({ ...b, port: up.port, socket: up.socket }))
  // The bridge is wanted when it starts: /orrery-in-browser or a saved wanted record starts it.
  return { up, record: { wanted: true, id, port: up.port, socket: up.socket, secret } }
}

/** Start the bridge once. Overlapping calls share one start. */
function ensureBridge($: EngineInterface): Promise<Up> {
  if (S.up !== null) return Promise.resolve(S.up)
  if (S.starting !== null) return S.starting
  const starting = (async () => {
    try {
      const { up, record } = await startBridge($)
      S.up = up
      S.record = record
      // The bridge stops 30 s after its start with no snapshot, so send the first one now.
      // A publish for the live pane may be in flight: wait for it, so this tick is not skipped.
      while (S.publishing !== null) await S.publishing
      await tick($)
      if (S.up === null) throw new Error('it did not take the first snapshot')
      ensurePoll($)
      return up
    } catch (err) {
      await stopChild($)
      throw err
    } finally {
      S.starting = null
    }
  })()
  S.starting = starting
  return starting
}

/**
 * POST to the bridge over its socket. Rejects after 3 s, so a wedged bridge cannot hold
 * /clear or the session end. A non-2xx answer rejects with BridgeAnswer.
 */
async function post($: EngineInterface, socket: string, path: string, body?: unknown): Promise<string> {
  let timer: Timer | null = null
  const timeout = new Promise<never>((_, reject) => {
    timer = $.clock.after(POST_MS, () => reject(new Error(`the bridge did not answer in ${POST_MS / 1000} s`)))
  })
  try {
    const res = await Promise.race([
      $.http.fetch(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        socketPath: socket,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      timeout,
    ])
    if (!res.ok) throw new BridgeAnswer(res.status)
    return res.text
  } finally {
    ;(timer as Timer | null)?.cancel()
  }
}

/**
 * Send one snapshot. An answer that is not 2xx skips it: the bridge is up, and the next tick sends again.
 * A connection error or a timeout marks the bridge down and stops it. Returns true when the bridge took it.
 */
async function send($: EngineInterface, up: Up, snapshot: Snapshot): Promise<boolean> {
  try {
    await post($, up.socket, '/snapshot', snapshot)
    return true
  } catch (err) {
    if (err instanceof BridgeAnswer) {
      $.ui.log(`Agent Orrery: the bridge did not take a snapshot: ${err.message}`, { to: 'debug' })
      return false
    }
    markDown()
    await stopChild($)
    return false
  }
}

const sameRecord = (a: BridgeState, b: BridgeState): boolean =>
  a.wanted === b.wanted && a.id === b.id && a.port === b.port && a.socket === b.socket && a.secret === b.secret

/**
 * Write the record of the running bridge into $.state when the saved record is not the same.
 * After /clear the new session has no record, so a reload would not start the bridge again.
 * A failure is ignored: the next tick tries again.
 */
async function keepRecord($: EngineInterface): Promise<void> {
  const record = S.record
  if (record === null) return
  try {
    if (sameRecord(await read($, bridgeAtom), record)) return
    // Read S.record again: the bridge can stop while the read waits.
    await update($, bridgeAtom, b => S.record ?? b)
  } catch (err) {
    $.ui.log(`Agent Orrery did not keep its bridge record: ${message(err)}`, { to: 'debug' })
  }
}

async function publishNext($: EngineInterface): Promise<void> {
  await keepRecord($)
  const [usage, agents, limits, main, model, now] = await Promise.all([
    $.session.usage(), $.agent.list(), $.agent.limits(), read($, mainAtom), $.session.model(), $.clock.now(),
  ])
  const built = buildSnapshot({
    model: main.model ?? (model || null),
    effort: main.effort,
    tokens: usage.context.tokens ?? null,
    window: usage.context.window ?? null,
    startedAt: usage.startedAt,
    costUsd: usage.cost?.usd ?? null,
  }, agents as EngineAgent[], limits.depth ?? null, S.tracker, now)
  S.tracker = built.tracker
  paneTakeSnapshot(built.snapshot)
  const up = S.up
  if (up === null) return
  if (sameContent(S.last, built.snapshot) && now - S.lastPostAt < RESEND_MS) return
  if (!(await send($, up, built.snapshot))) return
  S.last = built.snapshot
  S.lastPostAt = now
}

/** One poll step. Publishes go one at a time. A tick that finds one in flight does nothing. */
async function tick($: EngineInterface): Promise<void> {
  if ((S.up === null && !paneWantsLive()) || S.publishing !== null) return
  const publishing = publishNext($).catch(err => {
    $.ui.log(`Agent Orrery did not read the agent data: ${message(err)}`, { to: 'debug' })
  }).finally(() => {
    if (S.publishing === publishing) S.publishing = null
  })
  S.publishing = publishing
  await publishing
}

/** After /clear: wait for the publish in flight, then send an empty session and start over. */
async function clearSession($: EngineInterface): Promise<void> {
  while (S.publishing !== null) await S.publishing
  const clearing = (async () => {
    // The engine still lists the agents that ended before the clear. Keep their ids as
    // already expired, so a new 10 s does not start for them in the new session.
    const expired = Object.fromEntries(Object.keys(S.tracker.endedAt).map(id => [id, -Infinity]))
    S.tracker = { ...emptyTracker(), endedAt: expired }
    S.last = null
    paneClear()
    await update($, mainAtom, () => ({ model: null, effort: null }))
    const up = S.up
    if (up === null) return
    const now = await $.clock.now()
    if (await send($, up, emptySession(now))) S.lastPostAt = now
  })()
  const publishing = clearing.finally(() => {
    if (S.publishing === publishing) S.publishing = null
  })
  S.publishing = publishing
  await publishing
}

/**
 * The opener command. On Linux, xdg-open can run the browser in the foreground as the child,
 * and the host stops that child at a reload. So run it in its own session when `setsid -f` works.
 * The spawn has no stdio option, so `sh` closes the opener's stdio: a browser that stays in the
 * foreground then holds no pipe of the spawn. The target is `$1`. The shell never parses it.
 */
export function openerArgv(target: string, sysname: string, hasSetsidF: boolean): string[] {
  if (sysname === 'Darwin') return ['open', target]
  const opener = hasSetsidF ? 'setsid -f xdg-open' : 'xdg-open'
  return ['sh', '-c', `exec ${opener} "$1" </dev/null >/dev/null 2>&1`, 'orrery-open', target]
}

/** True only when `setsid -f` works. A BusyBox setsid is on PATH but has no -f: it exits 1. */
async function hasSetsid($: EngineInterface): Promise<boolean> {
  try {
    // A stuck sh must not hold /orrery-in-browser for the default 30 s.
    return (await $.process.run(['sh', '-c', 'setsid -f true'], { timeoutMs: 2000 })).exitCode === 0
  } catch {
    return false
  }
}

/** Start the opener. Do not wait for it. A failure is ignored: the text says to open the URL by hand. */
async function openPage($: EngineInterface, target: string, sysname: string): Promise<void> {
  const argv = openerArgv(target, sysname, sysname !== 'Darwin' && (await hasSetsid($)))
  void (async () => {
    try {
      for await (const piece of $.process.spawn({ argv })) void piece
    } catch {
      // No opener. The URL is in the text.
    }
  })()
}

/** Open the pane when the start-up decided so. takeOpen is compare-and-set: one copy alone opens. */
async function openIfDecided($: EngineInterface): Promise<void> {
  if (!(await takeOpen(storeFor($)))) return
  if ((await $.ui.panes()).some(p => p.id === PANE)) return
  await openPane($, 'live', false, true)
  if (paneWantsLive()) {
    ensurePoll($)
    void tick($)
  }
}

/** The /config row that draws the pane with half blocks, for fonts that draw quadrant blocks badly. */
const HALF_BLOCKS_FIELD = 'halfBlockPixels'
/** The /config row that lets the pane draw the picture as an image where the terminal can. */
const IMAGES_FIELD = 'imagePixels'

export const register: Register = (on, options) => {
  // The options are fixed for an activation: a change in /config reloads the plugin.
  registerPane(on, { idle: pollIdle }, options[HALF_BLOCKS_FIELD] === true ? 'half' : 'quadrant', options[IMAGES_FIELD] !== false)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'orrery',
      description: 'Open Agent Orrery in a pane: your agents as planets and moons, beside the chat.',
      argumentHint: '[demo | auto on|off]',
    })
    await $.command.register({
      name: 'orrery-in-browser',
      description: 'Open Agent Orrery in a browser tab, in 3D.',
      argumentHint: '[demo]',
      isTerminalOnly: true,
    })
    // After a reload the engine keeps the pane open. Start its loop again.
    if (e.isInteractive) {
      try {
        await resumePane($)
        if (paneWantsLive()) {
          ensurePoll($)
          void tick($)
        }
      } catch (err) {
        $.ui.log(`Agent Orrery did not resume its pane: ${message(err)}`, { to: 'debug' })
      }
      // The agent-visualizer start-up: claim once after an install, then open at start when
      // auto-open is on. A reload after the start-up leaves the pane as it is.
      const store = storeFor($)
      if (await isStartedUp(store).catch(() => false)) {
        void openIfDecided($).catch(err => $.ui.log(`Agent Orrery open: ${message(err)}`, { to: 'debug' }))
      } else {
        // The /config rows come in a moment after session.start, so a timer runs it.
        $.clock.after(0, () => {
          void (async () => {
            await startUp($, PLUGIN, TITLE, COMMAND, options[CLAIM_FIELD] === true, options[AUTO_FIELD] !== false, store)
            await openIfDecided($)
          })().catch(err => $.ui.log(`Agent Orrery start-up: ${message(err)}`, { to: 'debug' }))
        })
      }
    }
    // After a reload, start the bridge again on the same port with the same secret.
    if (e.isInteractive && (await read($, bridgeAtom)).wanted) {
      void ensureBridge($).catch(err => {
        $.ui.log(`Agent Orrery did not start its bridge again: ${message(err)}`, { to: 'debug' })
      })
    }
    return started
  })

  // Another agent visualizer claimed in this session: the settle step needs its name.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a key-only matcher hears other plugins' keys
  on('state.set', { key: 'agentVisualizerClaim' } as never, async ($: EngineInterface, e: any, next: any) => {
    try {
      const claimer = otherClaimer(e, PLUGIN)
      if (claimer !== null) await noteClaimer(storeFor($), claimer)
    } catch (err) {
      $.ui.log(`Agent Orrery claim note: ${message(err)}`, { to: 'debug' })
    }
    return next(e)
  })

  // The claim row is bookkeeping: keep it out of /config.
  on('config.describe', { key: `agent-orrery.${CLAIM_FIELD}` }, (_, e) => hideClaimRow(e))

  on('command.run', { command: 'orrery' }, async ($, e) => {
    const [word, arg] = e.args.trim().split(/\s+/)
    const answer = await autoCommand($, PLUGIN, TITLE, COMMAND, word, arg)
    if (answer !== null) return { text: answer, isTextDisplayOnly: true }
    const mode = word === 'demo' ? 'demo' : 'live'
    const text = await openPane($, mode, e.presentation?.isColorless === true)
    if (paneWantsLive()) {
      ensurePoll($)
      // The first live picture comes now, not a second later.
      void tick($)
    }
    return { text, isTextDisplayOnly: true }
  })

  on('command.run', { command: 'orrery-in-browser' }, async ($, e) => {
    if (!(await hasNode($))) return { text: NODE_TEXT, isTextDisplayOnly: true }
    await update($, bridgeAtom, b => ({ ...b, wanted: true }))
    let up: Up
    try {
      up = await ensureBridge($)
    } catch (err) {
      return { text: `Agent Orrery did not start its bridge: ${message(err)}.`, isTextDisplayOnly: true }
    }
    const { sysname } = await $.session.machine()
    // The demo page reads no agent data, so it gets no pairing code.
    if (e.args.trim() === 'demo') {
      const url = `http://127.0.0.1:${up.port}/?demo=1`
      await openPage($, url, sysname)
      return { text: `Agent Orrery: ${url}\nIf no tab opened, open this URL.`, isTextDisplayOnly: true }
    }
    let code: string
    try {
      const v = JSON.parse(await post($, up.socket, '/pair-code')) as { code?: unknown }
      if (typeof v.code !== 'string' || !CODE_RE.test(v.code)) throw new Error('no code')
      code = v.code
    } catch {
      markDown()
      await stopChild($)
      return { text: 'Agent Orrery did not get a pairing code from its bridge. Run /orrery-in-browser again.', isTextDisplayOnly: true }
    }
    // Only this user's terminal sees the text. Other local users can read process arguments.
    const url = `http://127.0.0.1:${up.port}/#pair=${code}`
    if (sysname === 'Linux' && up.peerCheck) {
      // The bridge refuses /pair from any other user, so the code on the command line is no use
      // to them. The URL goes to the opener directly: a snap or Flatpak browser cannot read the redirect file.
      await openPage($, url, sysname)
    } else {
      // The opener gets the path of a private file.
      const file = await writeRedirect($, up.socket, url)
      if (file !== null) await openPage($, file, sysname)
    }
    return { text: `Agent Orrery: ${url}\nIf no tab opened, open this URL.`, isTextDisplayOnly: true }
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      try {
        const effort = e.effort ?? null
        const kept = await read($, mainAtom)
        if (kept.model !== e.model || kept.effort !== effort) await update($, mainAtom, () => ({ model: e.model, effort }))
      } catch {
        // The main model stays as it was. The snapshot falls back to the display name.
      }
    }
    return yield* next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      try {
        await clearSession($)
      } catch {
        // The page keeps the old view until the next snapshot.
      }
    }
    return next(e)
  })
}
