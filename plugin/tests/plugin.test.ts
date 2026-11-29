import type { On, ProcessSpawnRequest } from 'claude-code'
import { type Engine, expect, mock, test, type TestBody } from 'claude-code/testing'

const DATA = '/home/someone/.claude/plugins/data/agent-orrery-inline'
const START = { cwd: '/work/project', surface: 'terminal', isInteractive: true } as const
const HEX64 = /^[0-9a-f]{64}$/
const NOW = 1_000_000
/** The pair code the fake bridge gives. It is base64url, like a real one. */
const CODE = 'PairCode_Zx9-0123456789abcdefghijklmnopq'

type Fetch = { url: string; method: string | undefined; socketPath: string | undefined; body: unknown }

type WorldOptions = {
  /** What `node --version` prints. 'missing' makes the call reject. */
  node?: string
  /** Each bridge spawn, in order, gets the next entry. 'silent' writes nothing and stays up. */
  bridges?: Array<'ready' | 'rotated' | 'silent' | 'exits'>
  /** The status the fake bridge answers to POST /snapshot. 'error' is a connection error. */
  snapshotStatus?: number | 'error'
  /** What POST /pair-code gives. 'error' is a connection error. */
  pairCode?: 'ok' | 'error' | number
  /** Whether `setsid -f true` exits 0. A BusyBox setsid has no -f and exits 1. */
  setsid?: boolean
  /** Whether the old temp socket folder is there (the `test -d` check). */
  oldFolder?: boolean
  data?: string
  sysname?: string
  /**
   * The peerCheck field of the fake ready line. Left out, the line has no such field, as in v1.
   * A list gives each bridge spawn, in order, its own value.
   */
  peerCheck?: boolean | boolean[]
  /** State the plugin finds at start, by key, as the atoms keep it. */
  seed?: Record<string, { shape: string; value: unknown }>
}

/** Fakes for everything beneath the plugin. The arrays record what the plugin did. */
function world(on: On, opts: WorldOptions = {}) {
  const clock = mock.clock(on, { now: NOW })
  const spawns: ProcessSpawnRequest[] = []
  const runs: string[][] = []
  /** Every run and spawn, in the order the plugin made them. */
  const log: Array<{ kind: 'run' | 'spawn'; argv: string[] }> = []
  const stdins: Array<{ argv: string[]; stdin: string | undefined }> = []
  /** The init of each run, in order. */
  const inits: Array<{ argv: string[]; init: { timeoutMs?: number } | undefined }> = []
  const fetches: Fetch[] = []
  const commands: Array<Record<string, unknown>> = []
  const sets: Array<{ key: string; value: unknown }> = []
  const stopped: number[] = []
  const agents: unknown[] = []
  const hold: { snapshot: Promise<void> | null } = { snapshot: null }
  const bridges = [...(opts.bridges ?? [])]
  let bridgeCount = 0
  /** The aborts of the bridges that run. killBridges ends them, as the host does at a reload. */
  const kills: Array<() => void> = []
  /** The state of a new session, after newSession. Then it answers state.get and state.set, not the kit. */
  let session: Map<string, { value: unknown; version: number }> | null = null

  // The /config rows: auto-open is off here, so these tests see the bridge alone.
  on('config.list', () => ({ value: [{ key: 'agent-orrery.agentVisualizerAutoOpen', value: false }] as never }))
  on('command.register', (_, e) => {
    commands.push({ ...e })
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('ui.log', () => ({ value: undefined }))
  on('session.model', () => ({ value: 'Opus 5.5' }))
  on('session.machine', () => ({
    value: { sysname: opts.sysname ?? 'Darwin', release: '27.2.0', machine: 'arm64', packageManagers: [], runtimes: ['node'] },
  }))
  on('session.usage', () => ({
    value: { startedAt: 900_000, context: { tokens: 1000, window: 200_000 }, rateLimits: [], cost: { usd: 0.5 } },
  }))
  on('agent.list', () => ({ value: agents as never }))
  on('agent.limits', () => ({ value: { concurrent: 10, depth: 3, isBackgroundEnabled: true } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: opts.data ?? DATA, CLAUDE_PID: '4242', CLAUDECODE: '1' } }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    log.push({ kind: 'run', argv: [...e.argv] })
    stdins.push({ argv: [...e.argv], stdin: e.init?.stdin })
    inits.push({ argv: [...e.argv], init: e.init })
    const ok = (code: number) => ({ value: { exitCode: code, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv[0] === 'sh' && e.argv[2] === 'setsid -f true') return ok(opts.setsid ? 0 : 1)
    if (e.argv[0] === 'sh' && e.argv[2]?.startsWith('test -d')) return ok(opts.oldFolder ? 0 : 1)
    if (e.argv[0] === 'node') {
      if (opts.node === 'missing') throw new Error('spawn node ENOENT')
      return { value: { exitCode: 0, stdout: `${opts.node ?? 'v22.11.0'}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const out = e.argv[0] === 'mktemp' ? '/tmp/tmp.Ab12Cd\n' : ''
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('process.spawn', async function* (_, e, next) {
    spawns.push(e)
    log.push({ kind: 'spawn', argv: [...e.argv] })
    if (e.argv[0] !== 'node') return { value: { code: 0, signal: null } }
    const index = bridgeCount++
    const kind = bridges.shift() ?? 'ready'
    const argv = e.argv
    const socket = argv[argv.indexOf('--socket') + 1]
    const portAt = argv.indexOf('--port')
    const port = kind === 'rotated' ? 5555 : portAt >= 0 ? Number(argv[portAt + 1]) : 4100
    if (kind === 'exits') {
      yield { stream: 'stderr' as const, text: 'orrery bridge: socket in use\n' }
      return { value: { code: 1, signal: null } }
    }
    if (kind !== 'silent') {
      const check = Array.isArray(opts.peerCheck) ? opts.peerCheck[index] : opts.peerCheck
      const peer = check === undefined ? {} : { peerCheck: check }
      const line = JSON.stringify({ port, socket, rotated: kind === 'rotated', ...peer })
      yield { stream: 'stdout' as const, text: line.slice(0, 10) }
      yield { stream: 'stderr' as const, text: 'orrery bridge: listening\n' }
      yield { stream: 'stdout' as const, text: line.slice(10) + '\n' }
    }
    await new Promise<void>(r => {
      next.signal.addEventListener('abort', () => r())
      kills.push(r)
    })
    stopped.push(index)
    return { value: { code: null, signal: 'SIGTERM' } }
  })
  on('http.fetch', async (_, e) => {
    const body = typeof e.init?.body === 'string' && e.init.body !== '' ? JSON.parse(e.init.body) : undefined
    fetches.push({ url: e.url, method: e.init?.method, socketPath: e.init?.socketPath, body })
    if (e.url.endsWith('/pair-code')) {
      const pc = opts.pairCode ?? 'ok'
      if (pc === 'error') throw new Error('connect ECONNREFUSED')
      if (pc !== 'ok') return { value: { status: pc, ok: false, headers: {}, text: '' } }
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ code: CODE }) } }
    }
    if (hold.snapshot) await hold.snapshot
    const status = opts.snapshotStatus ?? 204
    if (status === 'error') throw new Error('connect ECONNREFUSED')
    return { value: { status, ok: status < 300, headers: {}, text: '' } }
  })
  on('state.get', async (_, e, next) => {
    if (session !== null) {
      const held = session.get(e.key)
      return { value: { value: held?.value as never, version: held?.version ?? 0 } }
    }
    const read = await next(e)
    const seeded = opts.seed?.[e.key]
    // A seeded value keeps the version the kit has, so the plugin's writes over it land.
    return read.value?.version === 0 && seeded ? { value: { value: seeded, version: 0 } } : read
  })
  on('state.set', async (_, e, next) => {
    sets.push({ key: e.key, value: e.value })
    if (session !== null) {
      const version = session.get(e.key)?.version ?? 0
      if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false as const, version } }
      session.set(e.key, { value: e.value, version: version + 1 })
      return { value: { isSet: true as const, version: version + 1 } }
    }
    return next(e)
  })

  /** Start a new session: its state is empty, as after /clear. */
  const newSession = () => {
    session = new Map()
  }
  /** End every bridge that runs, as the host does to the children of a module at a reload. */
  const killBridges = () => {
    for (const kill of kills.splice(0)) kill()
  }
  /** The value the new session holds under a key. */
  const held = (key: string) => session?.get(key)?.value as { shape: string; value: Record<string, unknown> } | undefined

  const bridgeSpawns = () => spawns.filter(s => s.argv[0] === 'node')
  const snapshots = () => fetches.filter(f => f.url.endsWith('/snapshot'))
  const lastSet = (key: string) => [...sets].reverse().find(s => s.key === key)?.value as { shape: string; value: Record<string, unknown> } | undefined
  const openers = () => spawns.filter(s => s.argv[0] !== 'node')
  const writes = () => stdins.filter(r => r.argv[0] === 'sh' && r.argv[2]?.includes('umask 077'))
  return {
    opts, clock, spawns, runs, log, stdins, inits, fetches, commands, sets, stopped, agents, hold,
    bridgeSpawns, snapshots, lastSet, openers, writes, newSession, killBridges, held,
  }
}

/** A test with the agent-visualizer fields set as after a claim, with auto-open off. */
const btest = (name: string, body: TestBody) =>
  test(name, { options: { agentVisualizerAutoOpen: false, agentVisualizerClaimed: true } }, body)

const orrery = ($: Engine, args = '') =>
  $.command.run({ command: 'orrery-in-browser', args } as never) as Promise<{ text?: string; isTextDisplayOnly?: true }>

const agent = (id: string, label = 'working') => ({
  id, description: 'desc ' + id, type: 'general-purpose', label, tokenCount: 10, startTime: 950_000, status: 'running',
  kind: 'local_agent', taskStatus: 'running', cwd: '/work/project', tokenSamples: [], hasRow: true,
})

btest('/orrery-in-browser starts the bridge with an absolute path, the plugin root as cwd, and the secret on stdin only', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)

  const [spawn] = w.bridgeSpawns()
  expect(w.bridgeSpawns()).toHaveLength(1)
  const argv = spawn!.argv
  const script = argv[1]!
  expect(script.startsWith('/')).toBe(true)
  expect(script.endsWith('/bridge/server.mjs')).toBe(true)
  const root = script.slice(0, -'/bridge/server.mjs'.length)
  expect(spawn!.cwd).toBe(root)
  expect(argv).toEqual(['node', script, '--socket', argv[3], '--dist', `${root}/web/dist`, '--parent-pid', '4242'])
  expect(spawn!.env).toEqual({ CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PID: '4242', CLAUDECODE: '1' })

  const input = spawn!.input ?? ''
  expect(input.endsWith('\n')).toBe(true)
  const { secret } = JSON.parse(input) as { secret: string }
  expect(secret).toMatch(HEX64)
  expect(argv.some(a => a.includes(secret))).toBe(false)
  expect(w.lastSet('bridge')?.value.secret).toBe(secret)
})

btest('/orrery-in-browser output is display-only and holds the URL with a pair fragment', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  const out = await orrery($)
  expect(out.isTextDisplayOnly).toBe(true)
  expect(out.text).toContain(`http://127.0.0.1:4100/#pair=${CODE}`)
  expect(out.text).toContain('If no tab opened, open this URL.')

  const pair = w.fetches.find(f => f.url.endsWith('/pair-code'))
  expect(pair?.method).toBe('POST')
  expect(pair?.socketPath).toBe(w.bridgeSpawns()[0]!.argv[3])

  const demo = await orrery($, 'demo')
  expect(demo.text).toContain('http://127.0.0.1:4100/?demo=1')
  expect(demo.text).not.toContain('#pair=')
})

btest('/orrery-in-browser demo asks for no pair code and opens the demo URL with no fragment', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  const out = await orrery($, 'demo')
  await w.clock.settle()
  expect(out.text).toContain('http://127.0.0.1:4100/?demo=1')
  expect(w.fetches.filter(f => f.url.endsWith('/pair-code'))).toEqual([])
  expect(w.openers().map(s => s.argv)).toEqual([['open', 'http://127.0.0.1:4100/?demo=1']])
  expect(w.writes()).toEqual([])
})

btest('no argv of any spawn or run holds the pair code on Darwin', async ($, on) => {
  const w = world(on, { sysname: 'Darwin', setsid: true })
  await $.session.start(START)
  await orrery($)
  await orrery($, 'demo')
  await w.clock.settle()
  const all = [...w.spawns.map(s => s.argv), ...w.runs]
  expect(all.some(argv => argv.some(a => a.includes('#pair=') || a.includes(CODE)))).toBe(false)
  expect(w.openers().length).toBeGreaterThan(0)
})

btest('no argv of any spawn or run holds the pair code on Linux', async ($, on) => {
  const w = world(on, { sysname: 'Linux', setsid: true })
  await $.session.start(START)
  await orrery($)
  await orrery($, 'demo')
  await w.clock.settle()
  const all = [...w.spawns.map(s => s.argv), ...w.runs]
  expect(all.some(argv => argv.some(a => a.includes('#pair=') || a.includes(CODE)))).toBe(false)
  expect(w.openers().length).toBeGreaterThan(0)
})

btest('/orrery-in-browser writes a private redirect file in the run folder, opens its path, and removes it after 30 s', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  const [write] = w.writes()
  expect(w.writes()).toHaveLength(1)
  const path = write!.argv[4]!
  // umask 077 makes the new file mode 0600.
  expect(write!.argv).toEqual(['sh', '-c', 'umask 077; rm -f "$1"; set -C; cat > "$1"', '_', path])
  const id = w.lastSet('bridge')?.value.id as string
  expect(path).toBe(`${DATA}/run/${id}.html`)
  const url = `http://127.0.0.1:4100/#pair=${CODE}`
  expect(write!.stdin).toContain(`<meta http-equiv="refresh" content="0;url=${url}">`)
  expect(write!.stdin).toContain(`location.replace(${JSON.stringify(url)})`)
  expect(write!.stdin).not.toMatch(/src=|href=/)
  expect(w.openers().map(s => s.argv)).toEqual([['open', path]])

  // The bridge start also removes an old file at this path. Count only the runs after the write.
  const wroteAt = w.runs.findIndex(r => r[0] === 'sh' && r[2]?.includes('umask 077'))
  const removed = () => w.runs.slice(wroteAt + 1).filter(r => r[0] === 'rm' && r[2] === path)
  await w.clock.advance(29_999)
  expect(removed()).toEqual([])
  await w.clock.advance(1)
  expect(removed()).toEqual([['rm', '-f', path]])
})

btest('the redirect file is removed when the bridge stops', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  const path = w.writes()[0]!.argv[4]!
  w.opts.snapshotStatus = 'error'
  w.agents.push(agent('a1'))
  await w.clock.advance(1_000)
  expect(w.stopped).toEqual([0])
  expect(w.runs).toContainEqual(['rm', '-f', path])
})

btest('/orrery-in-browser opens the file with open on Darwin', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.openers().map(s => s.argv)).toEqual([['open', w.writes()[0]!.argv[4]]])
})

const WITH_SETSID = 'exec setsid -f xdg-open "$1" </dev/null >/dev/null 2>&1'
const NO_SETSID = 'exec xdg-open "$1" </dev/null >/dev/null 2>&1'

btest('/orrery-in-browser on Linux runs xdg-open detached with setsid -f, with its stdio closed', async ($, on) => {
  const w = world(on, { sysname: 'Linux', setsid: true })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.runs).toContainEqual(['sh', '-c', 'setsid -f true'])
  expect(w.openers().map(s => s.argv)).toEqual([['sh', '-c', WITH_SETSID, 'orrery-open', w.writes()[0]!.argv[4]]])
})

btest('/orrery-in-browser on Linux gives the setsid probe a 2 s time limit', async ($, on) => {
  const w = world(on, { sysname: 'Linux', setsid: true })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  const probe = w.inits.find(r => r.argv[0] === 'sh' && r.argv[2] === 'setsid -f true')
  expect(probe?.init?.timeoutMs).toBe(2000)
})

btest('/orrery-in-browser on Linux uses plain xdg-open, with its stdio closed, when setsid -f fails', async ($, on) => {
  // A BusyBox setsid is on PATH but has no -f: `setsid -f true` exits 1.
  const w = world(on, { sysname: 'Linux', setsid: false })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.runs).toContainEqual(['sh', '-c', 'setsid -f true'])
  expect(w.openers().map(s => s.argv)).toEqual([['sh', '-c', NO_SETSID, 'orrery-open', w.writes()[0]!.argv[4]]])
})

const ODD_DATA = `/tmp/a b'c"d$(touch x)`

for (const setsid of [true, false]) {
  btest(`/orrery-in-browser on Linux passes a target with a space, a quote and $(...) unchanged as $1 (setsid -f: ${setsid})`, async ($, on) => {
    const w = world(on, { sysname: 'Linux', setsid, data: ODD_DATA })
    await $.session.start(START)
    await orrery($)
    await w.clock.settle()
    const path = w.writes()[0]!.argv[4]!
    expect(path.startsWith(`${ODD_DATA}/run/`)).toBe(true)
    expect(w.openers().map(s => s.argv)).toEqual([['sh', '-c', setsid ? WITH_SETSID : NO_SETSID, 'orrery-open', path]])
  })
}

btest('/orrery-in-browser on Linux with peerCheck: true opens the http URL directly and writes no redirect file', async ($, on) => {
  const w = world(on, { sysname: 'Linux', setsid: true, peerCheck: true })
  await $.session.start(START)
  const out = await orrery($)
  await w.clock.settle()
  const url = `http://127.0.0.1:4100/#pair=${CODE}`
  expect(w.writes()).toEqual([])
  expect(w.openers().map(s => s.argv)).toEqual([['sh', '-c', WITH_SETSID, 'orrery-open', url]])
  expect(out.text).toBe(`Agent Orrery: ${url}\nIf no tab opened, open this URL.`)
})

btest('/orrery-in-browser on Linux with peerCheck: true and no setsid -f opens the http URL with plain xdg-open', async ($, on) => {
  const w = world(on, { sysname: 'Linux', setsid: false, peerCheck: true })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.writes()).toEqual([])
  expect(w.openers().map(s => s.argv)).toEqual([['sh', '-c', NO_SETSID, 'orrery-open', `http://127.0.0.1:4100/#pair=${CODE}`]])
})

btest('/orrery-in-browser on Linux takes peerCheck from the last ready line after a rotated port', async ($, on) => {
  // The first ready line says false. A plugin that kept it would write a redirect file.
  const w = world(on, { sysname: 'Linux', setsid: true, peerCheck: [false, true], bridges: ['rotated', 'ready'] })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.writes()).toEqual([])
  expect(w.openers().map(s => s.argv)).toEqual([['sh', '-c', WITH_SETSID, 'orrery-open', `http://127.0.0.1:5555/#pair=${CODE}`]])
})

btest('/orrery-in-browser on Linux with peerCheck: false keeps the redirect file', async ($, on) => {
  const w = world(on, { sysname: 'Linux', setsid: true, peerCheck: false })
  await $.session.start(START)
  const out = await orrery($)
  await w.clock.settle()
  expect(w.writes()).toHaveLength(1)
  const path = w.writes()[0]!.argv[4]!
  expect(w.openers().map(s => s.argv)).toEqual([['sh', '-c', WITH_SETSID, 'orrery-open', path]])
  const all = [...w.spawns.map(s => s.argv), ...w.runs]
  expect(all.some(argv => argv.some(a => a.includes(CODE)))).toBe(false)
  expect(out.text).toBe(`Agent Orrery: http://127.0.0.1:4100/#pair=${CODE}\nIf no tab opened, open this URL.`)
})

btest('no bridge spawn passes --proc-net, the test-only flag', async ($, on) => {
  const w = world(on, { sysname: 'Linux', setsid: true, peerCheck: true, bridges: ['rotated', 'ready'] })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.bridgeSpawns()).toHaveLength(2)
  for (const s of w.bridgeSpawns()) expect(s.argv.some(a => a.includes('proc-net'))).toBe(false)
})

btest('/orrery-in-browser on Darwin keeps the redirect file even when the ready line says peerCheck: true', async ($, on) => {
  const w = world(on, { sysname: 'Darwin', peerCheck: true })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.writes()).toHaveLength(1)
  expect(w.openers().map(s => s.argv)).toEqual([['open', w.writes()[0]!.argv[4]]])
})

btest('/orrery-in-browser on Darwin does not probe setsid', async ($, on) => {
  const w = world(on, { sysname: 'Darwin', setsid: true })
  await $.session.start(START)
  await orrery($)
  await w.clock.settle()
  expect(w.runs.some(r => r[0] === 'sh' && r[2]?.includes('setsid'))).toBe(false)
})

btest('/orrery-in-browser is terminal-only; /orrery, the pane, is not', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  expect(w.commands).toEqual([
    expect.objectContaining({ name: 'orrery', argumentHint: '[demo | auto on|off]' }),
    expect.objectContaining({ name: 'orrery-in-browser', isTerminalOnly: true }),
  ])
  expect(w.commands[0]).not.toHaveProperty('isTerminalOnly')
})

btest('/orrery-in-browser reports missing node', async ($, on) => {
  const w = world(on, { node: 'missing' })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toBe('Agent Orrery needs Node 22 or later on PATH.')
  expect(w.bridgeSpawns()).toHaveLength(0)
})

btest('/orrery-in-browser reports a node below 22', async ($, on) => {
  const w = world(on, { node: 'v20.18.0' })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toBe('Agent Orrery needs Node 22 or later on PATH.')
  expect(w.bridgeSpawns()).toHaveLength(0)
})

btest('/orrery-in-browser reports a bridge that does not get ready in 5 s', async ($, on) => {
  const w = world(on, { bridges: ['silent'] })
  await $.session.start(START)
  const pending = orrery($)
  await w.clock.settle()
  await w.clock.advance(4_999)
  expect(w.stopped).toEqual([])
  await w.clock.advance(1)
  const out = await pending
  expect(out.text).toContain('did not start')
  expect(out.text).not.toContain('#pair=')
  await w.clock.settle()
  expect(w.stopped).toEqual([0])

  // The next /orrery tries again.
  const again = await orrery($)
  expect(w.bridgeSpawns()).toHaveLength(2)
  expect(again.text).toContain(`#pair=${CODE}`)
})

btest('/orrery-in-browser reports a bridge that exits before it is ready', async ($, on) => {
  const w = world(on, { bridges: ['exits'] })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toContain('did not start')
  expect(out.text).toContain('socket in use')
  expect(out.text).not.toContain('#pair=')

  // The next /orrery tries again.
  const again = await orrery($)
  expect(w.bridgeSpawns()).toHaveLength(2)
  expect(again.text).toContain(`#pair=${CODE}`)
})

btest('a bridge that does not take the first snapshot does not start', async ($, on) => {
  const w = world(on, { snapshotStatus: 'error' })
  await $.session.start(START)
  const out = await orrery($)
  await w.clock.settle()
  expect(out.text).toContain('did not start')
  expect(out.text).not.toContain('#pair=')
  expect(w.snapshots()).toHaveLength(1)
  expect(w.stopped).toEqual([0])

  // The next /orrery starts a new bridge.
  w.opts.snapshotStatus = 204
  const again = await orrery($)
  expect(w.bridgeSpawns()).toHaveLength(2)
  expect(again.text).toContain(`#pair=${CODE}`)
})

btest('a connection error on a snapshot POST stops the poll and the bridge', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  w.opts.snapshotStatus = 'error'
  w.agents.push(agent('a1'))
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(2)
  expect(w.stopped).toEqual([0])
  await w.clock.advance(6_000)
  expect(w.snapshots()).toHaveLength(2)

  // The next /orrery starts a new bridge.
  w.opts.snapshotStatus = 204
  await orrery($)
  expect(w.bridgeSpawns()).toHaveLength(2)
})

btest('a 4xx answer skips that snapshot and keeps the bridge', async ($, on) => {
  const w = world(on, { snapshotStatus: 400 })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toContain(`#pair=${CODE}`)
  expect(w.snapshots()).toHaveLength(1)
  // The snapshot was not taken, so the next tick sends it again.
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(2)
  expect(w.stopped).toEqual([])
})

btest('a 5xx answer skips that snapshot and keeps the bridge', async ($, on) => {
  const w = world(on, { snapshotStatus: 503 })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toContain(`#pair=${CODE}`)
  expect(w.snapshots()).toHaveLength(1)
  // The snapshot was not taken, so the next tick sends it again.
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(2)
  expect(w.stopped).toEqual([])
})

btest('a snapshot POST times out after 3 s and marks the bridge down', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  let release = () => {}
  w.hold.snapshot = new Promise<void>(r => (release = r))
  w.agents.push(agent('a1'))
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(2)
  await w.clock.advance(2_999)
  expect(w.stopped).toEqual([])
  await w.clock.advance(1)
  expect(w.stopped).toEqual([0])
  w.hold.snapshot = null
  release()

  await orrery($)
  expect(w.bridgeSpawns()).toHaveLength(2)
})

btest('clear does not hang on a wedged bridge', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  let release = () => {}
  w.hold.snapshot = new Promise<void>(r => (release = r))
  let isEnded = false
  const ended = $.session.end({ reason: 'clear', sessionId: 's1', resume: { sessionId: 's1' } } as never).then(() => {
    isEnded = true
  })
  await w.clock.advance(2_999)
  expect(isEnded).toBe(false)
  await w.clock.advance(1)
  await ended
  expect(isEnded).toBe(true)
  expect(w.stopped).toEqual([0])
  w.hold.snapshot = null
  release()
})

btest('a /pair-code connection error stops the bridge, and the next bridge gets its first snapshot at once', async ($, on) => {
  const w = world(on, { pairCode: 'error' })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toContain('did not get a pairing code')
  expect(w.stopped).toEqual([0])
  expect(w.snapshots()).toHaveLength(1)

  // Same content, less than 5 s later: the new bridge still gets a snapshot at once.
  w.opts.pairCode = 'ok'
  const again = await orrery($)
  expect(again.text).toContain(`#pair=${CODE}`)
  expect(w.bridgeSpawns()).toHaveLength(2)
  expect(w.snapshots()).toHaveLength(2)
  expect(w.snapshots()[1]!.socketPath).toBe(w.bridgeSpawns()[1]!.argv[3])
})

btest('a /pair-code 500 stops the bridge, and the next bridge gets its first snapshot at once', async ($, on) => {
  const w = world(on, { pairCode: 500 })
  await $.session.start(START)
  const out = await orrery($)
  expect(out.text).toContain('did not get a pairing code')
  expect(w.stopped).toEqual([0])
  expect(w.snapshots()).toHaveLength(1)

  // Same content, less than 5 s later: the new bridge still gets a snapshot at once.
  w.opts.pairCode = 'ok'
  const again = await orrery($)
  expect(again.text).toContain(`#pair=${CODE}`)
  expect(w.bridgeSpawns()).toHaveLength(2)
  expect(w.snapshots()).toHaveLength(2)
  expect(w.snapshots()[1]!.socketPath).toBe(w.bridgeSpawns()[1]!.argv[3])
})

btest('overlapping /orrery calls start one bridge', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  const [a, b] = await Promise.all([orrery($), orrery($)])
  expect(w.bridgeSpawns()).toHaveLength(1)
  expect(a.text).toContain(`#pair=${CODE}`)
  expect(b.text).toContain(`#pair=${CODE}`)
})

btest('socket name is per instance', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  const dir = `${DATA}/run`
  expect(w.runs).toContainEqual(['mkdir', '-p', dir])
  expect(w.runs).toContainEqual(['chmod', '700', dir])
  const socket = w.bridgeSpawns()[0]!.argv[3]!
  const id = w.lastSet('bridge')?.value.id as string
  expect(id).toMatch(/^[0-9a-f]{8}$/)
  expect(socket).toBe(`${dir}/${id}.sock`)
  expect(w.lastSet('bridge')?.value.socket).toBe(socket)
})

btest('a long data path puts the socket in a private temp folder', async ($, on) => {
  const w = world(on, { data: '/home/someone/' + 'x'.repeat(100) })
  await $.session.start(START)
  await orrery($)
  expect(w.runs).toContainEqual(['mktemp', '-d'])
  const id = w.lastSet('bridge')?.value.id as string
  expect(w.bridgeSpawns()[0]!.argv[3]).toBe(`/tmp/tmp.Ab12Cd/${id}.sock`)
})

btest('a long data path uses the saved temp folder again while it is there', async ($, on) => {
  const w = world(on, {
    data: '/home/someone/' + 'x'.repeat(100),
    oldFolder: true,
    seed: { bridge: { shape: 'bridge-1', value: { wanted: false, id: '0badc0de', port: 4321, socket: '/tmp/tmp.Old123/0badc0de.sock', secret: 'ab'.repeat(32) } } },
  })
  await $.session.start(START)
  await orrery($)
  const socket = w.bridgeSpawns()[0]!.argv[3]
  expect(w.runs).not.toContainEqual(['mktemp', '-d'])
  expect(socket).toBe('/tmp/tmp.Old123/0badc0de.sock')
})

btest('a long data path makes a new temp folder when the saved one is gone', async ($, on) => {
  const w = world(on, {
    data: '/home/someone/' + 'x'.repeat(100),
    oldFolder: false,
    seed: { bridge: { shape: 'bridge-1', value: { wanted: false, id: '0badc0de', port: 4321, socket: '/tmp/tmp.Old123/0badc0de.sock', secret: 'ab'.repeat(32) } } },
  })
  await $.session.start(START)
  await orrery($)
  const socket = w.bridgeSpawns()[0]!.argv[3]
  expect(w.runs).toContainEqual(['mktemp', '-d'])
  expect(socket).toBe('/tmp/tmp.Ab12Cd/0badc0de.sock')
})

btest('posts snapshots over the socket only when content changed or after 5 s', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  const socket = w.bridgeSpawns()[0]!.argv[3]
  // The first snapshot goes at once after the ready line.
  expect(w.snapshots()).toHaveLength(1)
  const first = w.snapshots()[0]!
  expect(first.method).toBe('POST')
  expect(first.socketPath).toBe(socket)
  expect(first.body).toMatchObject({ v: 1, t: NOW, session: { startedAt: 900_000, costUsd: 0.5, depthLimit: 3 } })

  // No change: no post for 4 s, then one at 5 s.
  await w.clock.advance(4_000)
  expect(w.snapshots()).toHaveLength(1)
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(2)

  // A change goes at the next tick.
  w.agents.push(agent('a1'))
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(3)
  expect((w.snapshots()[2]!.body as { agents: Array<{ id: string }> }).agents.map(r => r.id)).toEqual(['main', 'a1'])
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(3)
  expect(w.snapshots().every(s => s.socketPath === socket)).toBe(true)
})

btest('restarts the bridge and the poll on reload with the saved port and secret', async ($, on) => {
  const secret = 'ab'.repeat(32)
  const socket = `${DATA}/run/0badc0de.sock`
  const w = world(on, {
    seed: { bridge: { shape: 'bridge-1', value: { wanted: true, id: '0badc0de', port: 4321, socket, secret } } },
  })
  await $.session.start(START)
  await w.clock.settle()

  const [spawn] = w.bridgeSpawns()
  expect(w.bridgeSpawns()).toHaveLength(1)
  expect(spawn!.argv).toContain('--port')
  expect(spawn!.argv[spawn!.argv.indexOf('--port') + 1]).toBe('4321')
  expect(spawn!.argv[3]).toBe(socket)
  expect(JSON.parse(spawn!.input ?? '')).toEqual({ secret })

  // The poll runs: the first snapshot at once, then a change at the next tick.
  expect(w.snapshots()).toHaveLength(1)
  w.agents.push(agent('a1'))
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(2)
})

/** The log index of the first entry that matches, or -1. */
const indexIn = (log: Array<{ kind: string; argv: string[] }>, kind: string, match: (argv: string[]) => boolean) =>
  log.findIndex(l => l.kind === kind && match(l.argv))

btest('a reload removes the old redirect file before the new spawn', async ($, on) => {
  // The seeded record is the state after a reload. This module ran no /orrery, so it has no S.redirect.
  const socket = `${DATA}/run/0badc0de.sock`
  const w = world(on, {
    seed: { bridge: { shape: 'bridge-1', value: { wanted: true, id: '0badc0de', port: 4321, socket, secret: 'ab'.repeat(32) } } },
  })
  await $.session.start(START)
  await w.clock.settle()
  const rm = indexIn(w.log, 'run', a => a.join(' ') === `rm -f ${DATA}/run/0badc0de.html`)
  const spawn = indexIn(w.log, 'spawn', a => a[0] === 'node')
  expect(spawn).toBeGreaterThanOrEqual(0)
  expect(rm).toBeGreaterThanOrEqual(0)
  expect(rm).toBeLessThan(spawn)
})

btest('a reload with a long data path removes the old redirect file in the temp folder before the new spawn', async ($, on) => {
  const socket = '/tmp/tmp.Old123/0badc0de.sock'
  const w = world(on, {
    data: '/home/someone/' + 'x'.repeat(100),
    oldFolder: true,
    seed: { bridge: { shape: 'bridge-1', value: { wanted: true, id: '0badc0de', port: 4321, socket, secret: 'ab'.repeat(32) } } },
  })
  await $.session.start(START)
  await w.clock.settle()
  const rm = indexIn(w.log, 'run', a => a.join(' ') === 'rm -f /tmp/tmp.Old123/0badc0de.html')
  const spawn = indexIn(w.log, 'spawn', a => a[0] === 'node')
  expect(w.bridgeSpawns()[0]!.argv[3]).toBe(socket)
  expect(spawn).toBeGreaterThanOrEqual(0)
  expect(rm).toBeGreaterThanOrEqual(0)
  expect(rm).toBeLessThan(spawn)
})

btest('a rotated ready line makes a new secret', async ($, on) => {
  const secret = 'ab'.repeat(32)
  const socket = `${DATA}/run/0badc0de.sock`
  const w = world(on, {
    bridges: ['rotated', 'ready'],
    seed: { bridge: { shape: 'bridge-1', value: { wanted: true, id: '0badc0de', port: 4321, socket, secret } } },
  })
  await $.session.start({ ...START, isInteractive: false })
  const out = await orrery($)

  const [first, second] = w.bridgeSpawns()
  expect(w.bridgeSpawns()).toHaveLength(2)
  expect(JSON.parse(first!.input ?? '')).toEqual({ secret })
  expect(w.stopped).toContain(0)
  const fresh = (JSON.parse(second!.input ?? '') as { secret: string }).secret
  expect(fresh).toMatch(HEX64)
  expect(fresh).not.toBe(secret)
  expect(second!.argv[second!.argv.indexOf('--port') + 1]).toBe('5555')
  expect(w.lastSet('bridge')?.value).toMatchObject({ port: 5555, secret: fresh })
  expect(out.text).toContain(`http://127.0.0.1:5555/#pair=${CODE}`)
})

btest('does not start the bridge at session start when not wanted or not interactive', async ($, on) => {
  const w = world(on, {
    seed: { bridge: { shape: 'bridge-1', value: { wanted: true, id: '0badc0de', port: 4321, socket: null, secret: 'ab'.repeat(32) } } },
  })
  await $.session.start({ ...START, isInteractive: false })
  await w.clock.advance(2_000)
  expect(w.bridgeSpawns()).toHaveLength(0)
})

btest('does not start the bridge at session start when it was never wanted', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.advance(2_000)
  expect(w.bridgeSpawns()).toHaveLength(0)
  expect(w.snapshots()).toHaveLength(0)
})

const STEP = { turnId: 't1', index: 0, model: 'claude-opus-5-5', effort: 'high' as const, messageCount: 3 }
const RESULT = { turnId: 't1', index: 0, answer: 'hi', toolUses: [], stopReason: 'end_turn' as const, usage: null }

function stepBeneath(on: On) {
  on('turn.step', async function* () {
    yield { kind: 'text' as const, index: 0, text: 'h' }
    yield { kind: 'text' as const, index: 0, text: 'i' }
    return RESULT
  })
}

async function runStep($: Engine, input: Record<string, unknown>) {
  const stream = $.turn.step(input as never)
  const chunks: unknown[] = []
  for (;;) {
    const r = await stream.next()
    if (r.done) return { chunks, result: r.value }
    chunks.push(r.value)
  }
}

btest('turn.step on the main loop stores model and effort and forwards every chunk and the result', async ($, on) => {
  const w = world(on)
  stepBeneath(on)
  await $.session.start(START)
  const { chunks, result } = await runStep($, STEP)
  expect(chunks).toEqual([
    { kind: 'text', index: 0, text: 'h' },
    { kind: 'text', index: 0, text: 'i' },
  ])
  expect(result).toEqual(RESULT)
  expect(w.lastSet('main')?.value).toEqual({ model: 'claude-opus-5-5', effort: 'high' })

  // The same model and effort again: no new write.
  const before = w.sets.length
  await runStep($, STEP)
  expect(w.sets.length).toBe(before)

  // The snapshot uses the stored model, not the display string.
  await orrery($)
  const main = (w.snapshots()[0]!.body as { agents: Array<{ model: string; effort: unknown }> }).agents[0]
  expect(main).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

btest('a subagent step changes nothing', async ($, on) => {
  const w = world(on)
  stepBeneath(on)
  await $.session.start(START)
  const { chunks, result } = await runStep($, { ...STEP, agentId: 'a1' })
  expect(chunks).toHaveLength(2)
  expect(result).toEqual(RESULT)
  expect(w.sets.filter(s => s.key === 'main')).toEqual([])
})

btest('clear waits for the publish in flight and sends an empty session', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  expect(w.snapshots()).toHaveLength(1)

  let release = () => {}
  w.hold.snapshot = new Promise<void>(r => (release = r))
  w.agents.push(agent('a1'))
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(2)

  const ended = $.session.end({ reason: 'clear', sessionId: 's1', resume: { sessionId: 's1' } } as never)
  await w.clock.settle()
  expect(w.snapshots()).toHaveLength(2)
  w.hold.snapshot = null
  release()
  await ended

  expect(w.snapshots()).toHaveLength(3)
  expect(w.snapshots()[2]!.body).toEqual({ v: 1, t: NOW + 1_000, session: { startedAt: NOW + 1_000, costUsd: null, depthLimit: null }, agents: [] })
  expect(w.lastSet('main')?.value).toEqual({ model: null, effort: null })

  // The last snapshot was reset, so the next tick posts at once.
  await w.clock.advance(1_000)
  expect(w.snapshots()).toHaveLength(4)
})

btest('after /clear, an agent that ended before the clear does not show again; a new agent shows', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  const old = agent('a1')
  w.agents.push(old)
  await w.clock.advance(1_000)
  ;(old as { status: string }).status = 'completed'
  await w.clock.advance(1_000)
  const ids = (n: number) => (w.snapshots()[n]!.body as { agents: Array<{ id: string }> }).agents.map(a => a.id)
  expect(ids(w.snapshots().length - 1)).toEqual(['main', 'a1'])

  // The engine still lists the ended agent after the clear.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { sessionId: 's1' } } as never)
  w.newSession()
  const mark = w.snapshots().length
  await w.clock.advance(1_000)
  expect(w.snapshots().length).toBeGreaterThan(mark)
  expect(ids(mark)).toEqual(['main'])

  w.agents.push(agent('a2'))
  await w.clock.advance(1_000)
  expect(ids(w.snapshots().length - 1)).toEqual(['main', 'a2'])
})

/** The record of the bridge that runs, from its spawn and its ready line (port 4100). */
function runningRecord(spawn: ProcessSpawnRequest) {
  const socket = spawn.argv[spawn.argv.indexOf('--socket') + 1]!
  const id = socket.slice(socket.lastIndexOf('/') + 1, -'.sock'.length)
  const { secret } = JSON.parse(spawn.input ?? '') as { secret: string }
  return { wanted: true, id, port: 4100, socket, secret }
}

btest('after /clear, the next tick writes the bridge record into the state of the new session', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  const record = runningRecord(w.bridgeSpawns()[0]!)
  expect(record.id).toMatch(/^[0-9a-f]{8}$/)
  expect(record.secret).toMatch(HEX64)

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { sessionId: 's1' } } as never)
  w.newSession()
  const mark = w.sets.length
  await w.clock.advance(1_000)
  const written = w.sets.slice(mark).filter(s => s.key === 'bridge')
  expect(written).toHaveLength(1)
  expect(w.held('bridge')).toEqual({ shape: 'bridge-1', value: record })

  // The record matches now, so the next ticks do not write it again.
  await w.clock.advance(3_000)
  expect(w.sets.slice(mark).filter(s => s.key === 'bridge')).toHaveLength(1)
  // The record holds no part of the snapshot, and no snapshot holds the secret.
  expect(w.snapshots().some(s => JSON.stringify(s.body).includes(record.secret))).toBe(false)
})

btest('a tick writes the bridge record again when the saved record does not match the running bridge', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  const record = runningRecord(w.bridgeSpawns()[0]!)

  // A new session where only wanted is set, for example by a second /orrery before the tick.
  w.newSession()
  await orrery($)
  expect(w.held('bridge')?.value).toEqual({ wanted: true, id: null, port: null, socket: null, secret: null })
  await w.clock.advance(1_000)
  expect(w.held('bridge')).toEqual({ shape: 'bridge-1', value: record })
})

btest('after /clear and a reload, the bridge starts again on the saved port with the saved secret', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await orrery($)
  const record = runningRecord(w.bridgeSpawns()[0]!)

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { sessionId: 's1' } } as never)
  w.newSession()
  await w.clock.advance(1_000)

  // The reload: the host stops the child, then session.start runs with the state of the new session.
  w.killBridges()
  await w.clock.settle()
  expect(w.stopped).toEqual([0])
  await $.session.start(START)
  await w.clock.settle()

  const spawns = w.bridgeSpawns()
  expect(spawns).toHaveLength(2)
  const again = spawns[1]!
  expect(again.argv[again.argv.indexOf('--port') + 1]).toBe(String(record.port))
  expect(again.argv[again.argv.indexOf('--socket') + 1]).toBe(record.socket)
  expect(JSON.parse(again.input ?? '')).toEqual({ secret: record.secret })
  expect(again.argv.some(a => a.includes(record.secret))).toBe(false)
})
