// The hooks module of Agent Orrery. It registers /orrery, starts the bridge child,
// reads the agent data every second and sends snapshots to the bridge over its Unix socket.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookStream, ProcessSpawnChunk, ProcessSpawnResult, Register, Timer } from 'claude-code'

import { emptySession } from '../contract/snapshot'
import type { Snapshot } from '../contract/snapshot'
import type { BridgeState, MainState } from '../types'
import { LineBuffer } from './lines'
import { buildSnapshot, emptyTracker, sameContent } from './snapshot'
import type { EngineAgent } from './snapshot'

// Change a shape tag when the fields of its value change. A value with another tag reads as new.
const bridgeAtom = atom({ plugin: 'agent-orrery', key: 'bridge' } as const,
  { wanted: false, id: null, port: null, socket: null, secret: null } as BridgeState, { shape: 'bridge-1' })
const mainAtom = atom({ plugin: 'agent-orrery', key: 'main' } as const,
  { model: null, effort: null } as MainState, { shape: 'main-1' })

const READY_MS = 5_000
const POLL_MS = 1_000
const RESEND_MS = 5_000
const STOP_MS = 3_000
const SOCKET_MAX = 100
const TAIL_MAX = 2_000
const NODE_MIN = 22
const NODE_TEXT = `Agent Orrery needs Node ${NODE_MIN} or later on PATH.`

type Up = { port: number; socket: string }
type Ready = Up & { rotated: boolean }
type Child = { stream: HookStream<ProcessSpawnChunk, ProcessSpawnResult>; ended: Promise<void> }

/** What the module keeps. A reload starts it over. $.state keeps the rest. */
const S = {
  up: null as Up | null,
  starting: null as Promise<Up> | null,
  child: null as Child | null,
  poll: null as Timer | null,
  tracker: emptyTracker(),
  last: null as Snapshot | null,
  lastPostAt: 0,
  publishing: null as Promise<void> | null,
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

/** Make the private socket folder. Use a private temp folder when the path is too long. */
async function socketFor($: EngineInterface, data: string | undefined, id: string): Promise<string> {
  if (!data) throw new Error('the plugin data folder is not known')
  const dir = `${data}/run`
  await run($, ['mkdir', '-p', dir])
  await run($, ['chmod', '700', dir])
  const path = `${dir}/${id}.sock`
  if (new TextEncoder().encode(path).length <= SOCKET_MAX) return path
  // mktemp -d makes the folder with mode 0700.
  const tmp = (await run($, ['mktemp', '-d'])).trim()
  return `${tmp}/${id}.sock`
}

function parseReady(line: string): Ready | null {
  try {
    const v = JSON.parse(line) as Partial<Ready>
    if (typeof v.port !== 'number' || typeof v.socket !== 'string') return null
    return { port: v.port, socket: v.socket, rotated: v.rotated === true }
  } catch {
    return null
  }
}

/** Stop the child and wait until its stream ends, for 3 s at most. */
async function stopChild($: EngineInterface): Promise<void> {
  const child = S.child
  S.child = null
  if (child === null) return
  try {
    await child.stream.return(undefined as never)
  } catch {
    // The stream ended already.
  }
  await Promise.race([child.ended, new Promise<void>(r => $.clock.after(STOP_MS, r))])
}

/** The bridge is gone, or must not be used. Stop the poll. A later /orrery starts it again. */
function markDown(): void {
  S.up = null
  S.poll?.cancel()
  S.poll = null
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
      }
    })()
    S.child = child
  })
}

async function startBridge($: EngineInterface): Promise<Up> {
  const saved = await read($, bridgeAtom)
  const env = await $.process.hookEnv()
  const id = saved.id ?? hex(4)
  const socket = await socketFor($, env.CLAUDE_PLUGIN_DATA, id)
  let secret = saved.secret ?? hex(32)
  await update($, bridgeAtom, b => ({ ...b, id, secret }))
  let ready = await spawnBridge($, env, socket, secret, saved.port)
  if (ready.rotated) {
    // A new port gets a new secret, so old tickets stop working. The running
    // bridge has the old secret, so start it again with the new one on the new port.
    secret = hex(32)
    await update($, bridgeAtom, b => ({ ...b, port: ready.port, secret }))
    await stopChild($)
    ready = await spawnBridge($, env, socket, secret, ready.port)
  }
  const up = { port: ready.port, socket: ready.socket }
  await update($, bridgeAtom, b => ({ ...b, port: up.port, socket: up.socket }))
  return up
}

/** Start the bridge once. Overlapping calls share one start. */
function ensureBridge($: EngineInterface): Promise<Up> {
  if (S.up !== null) return Promise.resolve(S.up)
  if (S.starting !== null) return S.starting
  const starting = (async () => {
    try {
      const up = await startBridge($)
      S.up = up
      // The bridge stops 30 s after its start with no snapshot, so send the first one now.
      await tick($)
      if (S.up !== null) {
        S.poll?.cancel()
        S.poll = $.clock.every(POLL_MS, () => void tick($))
      }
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

async function post($: EngineInterface, socket: string, path: string, body?: unknown): Promise<string> {
  const res = await $.http.fetch(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    socketPath: socket,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!res.ok) throw new Error(`the bridge answered ${res.status}`)
  return res.text
}

async function publishNext($: EngineInterface): Promise<void> {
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
  if (sameContent(S.last, built.snapshot) && now - S.lastPostAt < RESEND_MS) return
  const up = S.up
  if (up === null) return
  try {
    await post($, up.socket, '/snapshot', built.snapshot)
  } catch {
    markDown()
    await stopChild($)
    return
  }
  S.last = built.snapshot
  S.lastPostAt = now
}

/** One poll step. Publishes go one at a time. A tick that finds one in flight does nothing. */
async function tick($: EngineInterface): Promise<void> {
  if (S.up === null || S.publishing !== null) return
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
    S.tracker = emptyTracker()
    S.last = null
    await update($, mainAtom, () => ({ model: null, effort: null }))
    const up = S.up
    if (up === null) return
    const now = await $.clock.now()
    try {
      await post($, up.socket, '/snapshot', emptySession(now))
      S.lastPostAt = now
    } catch {
      markDown()
      await stopChild($)
    }
  })()
  const publishing = clearing.finally(() => {
    if (S.publishing === publishing) S.publishing = null
  })
  S.publishing = publishing
  await publishing
}

/** Start the opener. Do not wait for it. A failure is ignored: the text says to open the URL by hand. */
function openPage($: EngineInterface, url: string, sysname: string): void {
  const argv = sysname === 'Darwin' ? ['open', url] : ['xdg-open', url]
  void (async () => {
    try {
      for await (const piece of $.process.spawn({ argv })) void piece
    } catch {
      // No opener. The URL is in the text.
    }
  })()
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'orrery',
      description: 'Open Agent Orrery: your agents as planets and moons, in a browser tab.',
      argumentHint: '[demo]',
      isTerminalOnly: true,
    })
    // After a reload, start the bridge again on the same port with the same secret.
    if (e.isInteractive && (await read($, bridgeAtom)).wanted) {
      void ensureBridge($).catch(err => {
        $.ui.log(`Agent Orrery did not start its bridge again: ${message(err)}`, { to: 'debug' })
      })
    }
    return started
  })

  on('command.run', { command: 'orrery' }, async ($, e) => {
    if (!(await hasNode($))) return { text: NODE_TEXT, isTextDisplayOnly: true }
    await update($, bridgeAtom, b => ({ ...b, wanted: true }))
    let up: Up
    try {
      up = await ensureBridge($)
    } catch (err) {
      return { text: `Agent Orrery did not start its bridge: ${message(err)}.`, isTextDisplayOnly: true }
    }
    let code: string
    try {
      const v = JSON.parse(await post($, up.socket, '/pair-code')) as { code?: unknown }
      if (typeof v.code !== 'string') throw new Error('no code')
      code = v.code
    } catch {
      return { text: 'Agent Orrery did not get a pairing code from its bridge. Run /orrery again.', isTextDisplayOnly: true }
    }
    const isDemo = e.args.trim() === 'demo'
    const url = `http://127.0.0.1:${up.port}/${isDemo ? '?demo=1' : ''}#pair=${code}`
    const { sysname } = await $.session.machine()
    openPage($, url, sysname)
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
