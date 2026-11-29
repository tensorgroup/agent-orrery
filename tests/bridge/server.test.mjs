import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, lchmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { peerCheckAvailable } from '../../plugin/bridge/peer.mjs'

const SERVER = fileURLToPath(new URL('../../plugin/bridge/server.mjs', import.meta.url))
const SECRET = 'ab'.repeat(32)

// A broken bridge must fail a test, not hang the suite.
const T = { timeout: 15_000 }

const cleanups = []
after(async () => {
  for (const fn of cleanups.reverse()) await fn()
}, T)

/** A short temp folder with mode 0700. macOS limits socket paths to about 104 bytes. */
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'orr-'))
  chmodSync(dir, 0o700)
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const DIST = (() => {
  const dir = tempDir()
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)')
  return dir
})()

/** Start the bridge CLI. Resolve with the ready line, or reject on early exit or timeout. */
function startBridge({ dir = tempDir(), args = [], env = {}, secret = SECRET, timeout = 8000 } = {}) {
  const socket = join(dir, 'b.sock')
  const child = spawn(process.execPath, [SERVER, '--socket', socket, '--dist', DIST, ...args], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += d })
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  if (secret !== null) child.stdin.write(JSON.stringify({ secret }) + '\n')

  const ready = new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`no ready line; stderr: ${stderr}`)), timeout)
    child.stdout.on('data', (d) => {
      out += d
      const nl = out.indexOf('\n')
      if (nl >= 0) {
        clearTimeout(timer)
        resolve(JSON.parse(out.slice(0, nl)))
      }
    })
    exited.then(({ code }) => {
      clearTimeout(timer)
      reject(Object.assign(new Error(`exited ${code}; stderr: ${stderr}`), { code }))
    })
  })
  ready.catch(() => {})
  return { child, socket, dir, ready, exited, stderr: () => stderr }
}

/** One HTTP request with node:http. It can set Host and use a Unix socket. */
function request({ port, socketPath, method = 'GET', path = '/', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const opts = { method, path, headers, agent: false }
    if (socketPath) opts.socketPath = socketPath
    else Object.assign(opts, { host: '127.0.0.1', port })
    if (!('Host' in headers) && port) opts.headers = { Host: `127.0.0.1:${port}`, ...headers }
    let settled = false
    const req = http.request(opts, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        settled = true
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', (err) => { if (!settled) reject(err) })
    if (body !== undefined) req.end(body)
    else req.end()
  })
}

const postSnapshot = (socketPath, snap) =>
  request({ socketPath, method: 'POST', path: '/snapshot', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snap) })

async function pair(b, port) {
  const res = await request({ socketPath: b.socket, method: 'POST', path: '/pair-code' })
  assert.equal(res.status, 200)
  const { code } = JSON.parse(res.body)
  const p = await request({ port, method: 'POST', path: '/pair', body: JSON.stringify({ code }) })
  assert.equal(p.status, 200)
  return JSON.parse(p.body).ticket
}

/** Open an SSE stream. Collect the raw text. */
function openEvents(port, ticket) {
  const stream = { status: 0, headers: {}, text: '', req: null }
  const opened = new Promise((resolve, reject) => {
    stream.req = http.get(
      { host: '127.0.0.1', port, path: `/events?t=${encodeURIComponent(ticket)}`, headers: { Host: `127.0.0.1:${port}` }, agent: false },
      (res) => {
        stream.status = res.statusCode
        stream.headers = res.headers
        res.setEncoding('utf8')
        res.on('data', (d) => { stream.text += d })
        res.on('error', () => {})
        resolve(stream)
      },
    )
    stream.req.on('error', (err) => { if (!stream.status) reject(err) })
  })
  cleanups.push(() => stream.req.destroy())
  return opened
}

async function waitFor(pred, ms = 3000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 10))
  }
}

const snap = (n) => ({ v: 1, t: n, session: { startedAt: 1, costUsd: null, depthLimit: null }, agents: [] })

/** A free TCP port on 127.0.0.1, still held by the returned server. */
function holdPort(port = 0) {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(port, '127.0.0.1', () => resolve(s))
  })
}

test('prints its ready line', T, async () => {
  const b = startBridge()
  const ready = await b.ready
  assert.equal(typeof ready.port, 'number')
  assert.ok(ready.port > 0)
  assert.equal(ready.socket, b.socket)
  assert.equal(ready.rotated, false)
  // With no --proc-net, the check is on only on Linux, where the bridge reads the real /proc/net/tcp.
  // Compute it as the bridge does: WSL, or a host with no readable /proc/net/tcp, gives false.
  assert.equal(ready.peerCheck, process.platform === 'linux' && peerCheckAvailable(ready.port))
})

test('refuses a folder that is not 0700', T, async () => {
  const dir = tempDir()
  chmodSync(dir, 0o755)
  const b = startBridge({ dir })
  await assert.rejects(b.ready, /exited 1; stderr: orrery bridge: socket folder/)
  assert.equal(existsSync(b.socket), false)
})

test('refuses a folder that is a link', T, async () => {
  const real = tempDir()
  const link = join(tempDir(), 'ln')
  symlinkSync(real, link)
  // Give the link itself mode 0700 where the OS allows it, so only the link check can refuse it.
  if (typeof lchmodSync === 'function') lchmodSync(link, 0o700)
  const b = startBridge({ dir: link })
  // Match the link reason. The mode check alone must not pass this test.
  await assert.rejects(b.ready, /exited 1; stderr: orrery bridge: socket folder .* not a link/)
  assert.equal(existsSync(join(real, 'b.sock')), false)
})

test('refuses to start without a secret on stdin', T, async () => {
  const b = startBridge({ secret: null })
  b.child.stdin.end('not json\n')
  await assert.rejects(b.ready, /exited 1; stderr: orrery bridge: .*secret/)
})

test('refuses a stdin line longer than 4 KB', T, async () => {
  const b = startBridge({ secret: null })
  // No newline, so the bridge must stop at the cap and not wait for more.
  b.child.stdin.write('{"secret":"' + 'a'.repeat(5000))
  await assert.rejects(b.ready, /exited 1; stderr: orrery bridge: .*longer than 4 KB/)
  assert.equal(existsSync(b.socket), false)
})

test('socket file has mode 0600', T, async () => {
  const b = startBridge()
  await b.ready
  const st = lstatSync(b.socket)
  assert.ok(st.isSocket())
  assert.equal(st.mode & 0o777, 0o600)
})

test('serves index.html with the security headers and .js as text/javascript', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  const res = await request({ port, path: '/' })
  assert.equal(res.status, 200)
  assert.match(res.headers['content-type'], /^text\/html/)
  assert.equal(res.body, '<!doctype html><title>t</title>')
  assert.equal(res.headers['content-security-policy'], "default-src 'self'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'")
  assert.equal(res.headers['x-content-type-options'], 'nosniff')
  assert.equal(res.headers['referrer-policy'], 'no-referrer')
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(res.headers['access-control-allow-origin'], undefined)
  const js = await request({ port, path: '/assets/app.js' })
  assert.equal(js.status, 200)
  assert.equal(js.headers['content-type'], 'text/javascript')
  assert.equal(js.body, 'console.log(1)')
  const missing = await request({ port, path: '/nope.js' })
  assert.equal(missing.status, 404)
  assert.equal(missing.headers['x-content-type-options'], 'nosniff')
})

test('ignores the query on static paths', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  assert.equal((await request({ port, path: '/?pair=x' })).status, 200)
  assert.equal((await request({ port, path: '/assets/app.js?v=2' })).body, 'console.log(1)')
})

test('answers 204 for favicon.ico', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  const res = await request({ port, path: '/favicon.ico' })
  assert.equal(res.status, 204)
})

test('refuses a bad Host with 421', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  assert.equal((await request({ port, path: '/', headers: { Host: `evil.com:${port}` } })).status, 421)
  assert.equal((await request({ port, path: '/', headers: { Host: `127.0.0.1:${port + 1}` } })).status, 421)
  assert.equal((await request({ port, path: '/', headers: { Host: `localhost:${port}` } })).status, 200)
})

test('refuses a foreign Origin with 403', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  // Use a request that succeeds without the Origin header, so only the Origin check can refuse it.
  const bad = await request({ port, path: '/', headers: { Origin: 'http://evil.com' } })
  assert.equal(bad.status, 403)
  assert.equal(bad.headers['x-content-type-options'], 'nosniff')
  const res = await request({ socketPath: b.socket, method: 'POST', path: '/pair-code' })
  const { code } = JSON.parse(res.body)
  const badPair = await request({ port, method: 'POST', path: '/pair', headers: { Origin: 'null' }, body: JSON.stringify({ code }) })
  assert.equal(badPair.status, 403)
  // The refused request did not use the code.
  assert.equal((await request({ port, method: 'POST', path: '/pair', body: JSON.stringify({ code }) })).status, 200)
  const own = await request({ port, path: '/', headers: { Origin: `http://127.0.0.1:${port}` } })
  assert.equal(own.status, 200)
})

test('has no write path on TCP', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  assert.equal((await request({ port, method: 'POST', path: '/snapshot', body: JSON.stringify(snap(1)) })).status, 404)
  assert.equal((await request({ port, method: 'POST', path: '/pair-code' })).status, 404)
  assert.equal((await request({ port, method: 'PUT', path: '/' })).status, 404)
  assert.equal((await request({ port, path: '//' })).status, 404)
})

test('rejects a body over 256 KB with 413 and bad JSON with 400', T, async () => {
  const b = startBridge()
  await b.ready
  const big = await request({ socketPath: b.socket, method: 'POST', path: '/snapshot', body: 'x'.repeat(300 * 1024) })
  assert.equal(big.status, 413)
  const bad = await request({ socketPath: b.socket, method: 'POST', path: '/snapshot', body: '{nope' })
  assert.equal(bad.status, 400)
  const ok = await postSnapshot(b.socket, snap(1))
  assert.equal(ok.status, 204)
})

test('pairs and streams', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  const ticket = await pair(b, port)
  const s = await openEvents(port, ticket)
  assert.equal(s.status, 200)
  assert.match(s.headers['content-type'], /^text\/event-stream/)
  assert.equal(s.headers['x-content-type-options'], 'nosniff')
  await waitFor(() => s.text.includes('retry: 1000\n'))
  assert.equal((await postSnapshot(b.socket, { ...snap(7), extra: 'kept' })).status, 204)
  await waitFor(() => s.text.includes('event: snapshot\n'))
  assert.ok(s.text.includes(`data: ${JSON.stringify({ ...snap(7), extra: 'kept' })}\n\n`))
  assert.equal((await postSnapshot(b.socket, snap(8))).status, 204)
  await waitFor(() => s.text.includes(`data: ${JSON.stringify(snap(8))}\n\n`))
  // A pair code works only one time.
  const res = await request({ socketPath: b.socket, method: 'POST', path: '/pair-code' })
  const { code } = JSON.parse(res.body)
  assert.equal((await request({ port, method: 'POST', path: '/pair', body: JSON.stringify({ code }) })).status, 200)
  assert.equal((await request({ port, method: 'POST', path: '/pair', body: JSON.stringify({ code }) })).status, 403)
})

test('sends the last snapshot on connect', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  await postSnapshot(b.socket, snap(1))
  await postSnapshot(b.socket, snap(2))
  const s = await openEvents(port, await pair(b, port))
  await waitFor(() => s.text.includes('event: snapshot\n'))
  assert.ok(s.text.startsWith('retry: 1000\n'))
  assert.ok(s.text.includes(`data: ${JSON.stringify(snap(2))}\n\n`))
  assert.ok(!s.text.includes(`data: ${JSON.stringify(snap(1))}\n\n`))
})

test('refuses events without a valid ticket with 401', T, async () => {
  const b = startBridge()
  const { port } = await b.ready
  assert.equal((await request({ port, path: '/events' })).status, 401)
  assert.equal((await request({ port, path: '/events?t=abc.def' })).status, 401)
  const other = startBridge({ secret: 'cd'.repeat(32) })
  const otherPort = (await other.ready).port
  const foreign = await pair(other, otherPort)
  assert.equal((await request({ port, path: `/events?t=${encodeURIComponent(foreign)}` })).status, 401)
})

test('a ticket survives a restart with the same secret and port', T, async () => {
  const dir = tempDir()
  const first = startBridge({ dir })
  const { port } = await first.ready
  const ticket = await pair(first, port)
  first.child.kill('SIGTERM')
  await first.exited
  const second = startBridge({ dir, args: ['--port', String(port)] })
  const ready = await second.ready
  assert.equal(ready.port, port)
  const s = await openEvents(port, ticket)
  assert.equal(s.status, 200)
})

test('retries a busy saved port for 3 s', T, async () => {
  const holder = await holdPort()
  const port = holder.address().port
  const b = startBridge({ args: ['--port', String(port)] })
  setTimeout(() => holder.close(), 1000)
  const ready = await b.ready
  assert.equal(ready.port, port)
  assert.equal(ready.rotated, false)
})

test('takes a new port after 3 s', T, async () => {
  const holder = await holdPort()
  cleanups.push(() => new Promise((r) => holder.close(r)))
  const port = holder.address().port
  const started = Date.now()
  const b = startBridge({ args: ['--port', String(port)] })
  const ready = await b.ready
  // The bridge starts its 3 s clock after node starts, so keep a wide margin.
  assert.ok(Date.now() - started >= 2500)
  assert.notEqual(ready.port, port)
  assert.equal(ready.rotated, true)
})

test('two bridges with different sockets do not touch each other', T, async () => {
  const a = startBridge()
  const b = startBridge()
  const [ra, rb] = await Promise.all([a.ready, b.ready])
  assert.notEqual(ra.port, rb.port)
  const sb = await openEvents(rb.port, await pair(b, rb.port))
  await postSnapshot(a.socket, snap(1))
  await new Promise((r) => setTimeout(r, 100))
  assert.ok(!sb.text.includes('event: snapshot'))
  a.child.kill('SIGTERM')
  await a.exited
  assert.equal(existsSync(a.socket), false)
  assert.ok(lstatSync(b.socket).isSocket())
  assert.equal((await request({ socketPath: b.socket, method: 'POST', path: '/pair-code' })).status, 200)
})

test('does not remove a live socket', T, async () => {
  const dir = tempDir()
  const a = startBridge({ dir })
  await a.ready
  const ino = statSync(a.socket).ino
  const b = startBridge({ dir })
  await assert.rejects(b.ready, /exited 1; stderr: orrery bridge: .*in use/)
  assert.equal(statSync(a.socket).ino, ino)
  assert.equal((await request({ socketPath: a.socket, method: 'POST', path: '/pair-code' })).status, 200)
})

test('waits for a live socket to go away for 3 s', T, async () => {
  const dir = tempDir()
  const a = startBridge({ dir })
  await a.ready
  const b = startBridge({ dir })
  // The old bridge stops 1 s later, as at a reload.
  setTimeout(() => a.child.kill('SIGTERM'), 1000)
  await b.ready
  assert.equal((await request({ socketPath: b.socket, method: 'POST', path: '/pair-code' })).status, 200)
})

test('removes a stale socket and refuses a file that is not a socket', T, async () => {
  const dir = tempDir()
  const a = startBridge({ dir })
  await a.ready
  a.child.kill('SIGKILL')
  await a.exited
  assert.ok(lstatSync(a.socket).isSocket())
  const b = startBridge({ dir })
  await b.ready
  assert.equal((await request({ socketPath: b.socket, method: 'POST', path: '/pair-code' })).status, 200)

  const other = tempDir()
  writeFileSync(join(other, 'b.sock'), 'plain file')
  const c = startBridge({ dir: other })
  await assert.rejects(c.ready, /exited 1; stderr: orrery bridge: .*not a socket/)
  assert.ok(lstatSync(join(other, 'b.sock')).isFile())
})

test('exits after the idle time', T, async () => {
  const b = startBridge({ env: { ORRERY_IDLE_MS: '400' } })
  await b.ready
  await new Promise((r) => setTimeout(r, 250))
  await postSnapshot(b.socket, snap(1))
  const t0 = Date.now()
  const { code } = await b.exited
  // The snapshot reset the timer, so the exit came about 400 ms after it.
  assert.ok(Date.now() - t0 >= 300)
  assert.equal(code, 0)
  assert.equal(existsSync(b.socket), false)
})

test('exits when the parent pid is gone', T, async () => {
  const parent = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const parentGone = new Promise((r) => parent.on('exit', r))
  cleanups.push(async () => { if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL'); await parentGone })
  const b = startBridge({ args: ['--parent-pid', String(parent.pid)], env: { ORRERY_PID_CHECK_MS: '50' } })
  await b.ready
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(b.child.exitCode, null)
  parent.kill('SIGKILL')
  await parentGone
  const { code } = await b.exited
  assert.equal(code, 0)
  assert.equal(existsSync(b.socket), false)
})

test('unlinks only its own socket at exit', T, async () => {
  for (const exitBy of ['SIGTERM', 'idle']) {
    const b = startBridge({ env: exitBy === 'idle' ? { ORRERY_IDLE_MS: '500' } : {} })
    await b.ready
    // Another process takes over the path with a new socket.
    unlinkSync(b.socket)
    const other = net.createServer((c) => c.end('mine'))
    await new Promise((r) => other.listen(b.socket, r))
    cleanups.push(() => new Promise((r) => (other.listening ? other.close(r) : r())))
    const ino = statSync(b.socket).ino
    if (exitBy === 'SIGTERM') b.child.kill('SIGTERM')
    const { code } = await b.exited
    assert.equal(code, 0)
    assert.equal(statSync(b.socket).ino, ino)
    const reply = await new Promise((resolve, reject) => {
      const c = net.connect(b.socket)
      let d = ''
      c.on('data', (x) => { d += x })
      c.on('end', () => resolve(d))
      c.on('error', reject)
    })
    assert.equal(reply, 'mine')
  }
})

/**
 * Place a regular file b.html, then start a bridge with b.sock next to it.
 * The file is there before the start, so a short idle timer cannot fire before the write.
 */
async function bridgeWithRedirect(env = {}) {
  const dir = tempDir()
  const html = join(dir, 'b.html')
  writeFileSync(html, '<!doctype html>', { mode: 0o600 })
  const b = startBridge({ dir, env })
  await b.ready
  return { b, html }
}

for (const [name, exitBy] of [['SIGTERM', 'SIGTERM'], ['SIGHUP', 'SIGHUP'], ['idle exit', 'idle']]) {
  test(`${name} removes the sibling redirect file`, T, async () => {
    const { b, html } = await bridgeWithRedirect(exitBy === 'idle' ? { ORRERY_IDLE_MS: '400' } : {})
    if (exitBy !== 'idle') b.child.kill(exitBy)
    const { code } = await b.exited
    assert.equal(code, 0)
    assert.equal(existsSync(html), false)
    assert.equal(existsSync(b.socket), false)
  })
}

test('a symlink named b.html is not removed', T, async () => {
  const b = startBridge()
  await b.ready
  const target = join(b.dir, 'target.txt')
  writeFileSync(target, 'keep')
  const html = join(b.dir, 'b.html')
  symlinkSync(target, html)
  b.child.kill('SIGTERM')
  await b.exited
  assert.equal(lstatSync(html).isSymbolicLink(), true)
  assert.equal(existsSync(target), true)
})

test("an old bridge does not remove a new bridge's file", T, async () => {
  const { b, html } = await bridgeWithRedirect()
  // A new bridge takes over the path with a new socket (a new inode).
  unlinkSync(b.socket)
  const other = net.createServer((c) => c.end('mine'))
  await new Promise((r) => other.listen(b.socket, r))
  cleanups.push(() => new Promise((r) => (other.listening ? other.close(r) : r())))
  b.child.kill('SIGTERM')
  const { code } = await b.exited
  assert.equal(code, 0)
  assert.equal(existsSync(html), true)
})

// The same-user check on /pair. macOS has no /proc, so these tests give the bridge a fake
// /proc/net folder with --proc-net. The plugin never passes that flag.
const hexPort = (p) => p.toString(16).toUpperCase().padStart(4, '0')
const TCP_HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n'
/** One /proc/net/tcp row between two 127.0.0.1 ends. Port 0 for the remote gives 00000000:0000. */
const tcpRow = (local, remote, st, uid) =>
  `   0: 0100007F:${hexPort(local)} ${remote === 0 ? '00000000' : '0100007F'}:${hexPort(remote)} ${st} ` +
  `00000000:00000000 00:00000000 00000000  ${uid}        0 1 1 0\n`

/** A fake /proc folder with a net folder in it. The bridge takes /proc as the parent of --proc-net. */
function fakeProc() {
  const proc = tempDir()
  const procNet = join(proc, 'net')
  mkdirSync(procNet)
  return { proc, procNet }
}

/**
 * Start a bridge on a known port with a fake /proc/net that holds its listening row.
 * Another process can take the free port between the probe and the bridge's listen.
 * Then the bridge moves to a new port, so try again with a new port, at most 5 times.
 */
async function peerBridge() {
  for (let attempt = 1; ; attempt++) {
    const holder = await holdPort()
    const port = holder.address().port
    await new Promise((r) => holder.close(r))
    const { procNet } = fakeProc()
    const listen = tcpRow(port, 0, '0A', process.getuid())
    writeFileSync(join(procNet, 'tcp'), TCP_HEADER + listen)
    const b = startBridge({ args: ['--port', String(port), '--proc-net', procNet] })
    const ready = await b.ready
    if (ready.port !== port && attempt < 5) {
      b.child.kill('SIGKILL')
      await b.exited
      continue
    }
    assert.equal(ready.port, port)
    /** Write the fake tcp file: the listening row and the given rows. */
    const setRows = (...rows) => writeFileSync(join(procNet, 'tcp'), TCP_HEADER + listen + rows.join(''))
    return { b, port, ready, procNet, setRows }
  }
}

/**
 * POST /pair on a new connection. After the connect, and before the request goes,
 * `before(clientPort)` writes the fake rows: the test learns its own port from its socket.
 */
function pairFrom(port, code, before) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1')
    sock.once('error', reject)
    sock.once('connect', () => {
      before(sock.localPort)
      const req = http.request(
        { method: 'POST', path: '/pair', headers: { Host: `127.0.0.1:${port}` }, createConnection: () => sock },
        (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => {
            sock.destroy()
            resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') })
          })
        },
      )
      req.on('error', reject)
      req.end(JSON.stringify({ code }))
    })
  })
}

async function newCode(b) {
  return JSON.parse((await request({ socketPath: b.socket, method: 'POST', path: '/pair-code' })).body).code
}

test('with a readable /proc/net/tcp, the ready line says peerCheck: true', T, async () => {
  const { ready } = await peerBridge()
  assert.equal(ready.peerCheck, true)
})

test('the peer check accepts /pair from the same uid', T, async () => {
  const { b, port, setRows } = await peerBridge()
  const res = await pairFrom(port, await newCode(b), (client) => setRows(tcpRow(client, port, '01', process.getuid())))
  assert.equal(res.status, 200)
  assert.equal(typeof JSON.parse(res.body).ticket, 'string')
})

test('the peer check refuses /pair from another uid, and the code still works for the same uid', T, async () => {
  const { b, port, setRows } = await peerBridge()
  const code = await newCode(b)
  const other = await pairFrom(port, code, (client) => setRows(tcpRow(client, port, '01', process.getuid() + 1)))
  assert.equal(other.status, 403)
  // The refusal comes before the code is used, so another user cannot burn it.
  const same = await pairFrom(port, code, (client) => setRows(tcpRow(client, port, '01', process.getuid())))
  assert.equal(same.status, 200)
})

test("the peer check refuses /pair with no client row, even when the bridge's own end is there", T, async () => {
  const { b, port, setRows } = await peerBridge()
  // Only the server end: local is the bridge, remote is the client, with the bridge's uid.
  const res = await pairFrom(port, await newCode(b), (client) => setRows(tcpRow(port, client, '01', process.getuid())))
  assert.equal(res.status, 403)
})

test('the peer check refuses /pair when the tcp file cannot be read after the start', T, async () => {
  const { b, port, procNet } = await peerBridge()
  const res = await pairFrom(port, await newCode(b), () => unlinkSync(join(procNet, 'tcp')))
  assert.equal(res.status, 403)
})

test('with no listening row in --proc-net, the ready line says peerCheck: false and /pair works as before', T, async () => {
  const { procNet } = fakeProc()
  writeFileSync(join(procNet, 'tcp'), TCP_HEADER)
  const b = startBridge({ args: ['--proc-net', procNet] })
  const ready = await b.ready
  assert.equal(ready.peerCheck, false)
  assert.equal(typeof (await pair(b, ready.port)), 'string')
})

test('on WSL, the ready line says peerCheck: false and /pair works as before', T, async () => {
  const holder = await holdPort()
  const port = holder.address().port
  await new Promise((r) => holder.close(r))
  const { proc, procNet } = fakeProc()
  writeFileSync(join(procNet, 'tcp'), TCP_HEADER + tcpRow(port, 0, '0A', process.getuid()))
  mkdirSync(join(proc, 'sys', 'kernel'), { recursive: true })
  writeFileSync(join(proc, 'sys', 'kernel', 'osrelease'), '5.15.167.4-microsoft-standard-WSL2\n')
  const b = startBridge({ args: ['--port', String(port), '--proc-net', procNet] })
  const ready = await b.ready
  assert.equal(ready.port, port)
  assert.equal(ready.peerCheck, false)
  // No client row is in the fake tcp file. With the check on, this pair would get 403.
  assert.equal(typeof (await pair(b, port)), 'string')
})

test('a wrong code gets its normal answer, and the bridge does not read /proc for it', T, async () => {
  const { b, port, procNet } = await peerBridge()
  // A FIFO with no writer: a read of it would block the bridge, and no answer would come.
  unlinkSync(join(procNet, 'tcp'))
  execFileSync('mkfifo', [join(procNet, 'tcp')])
  const wrong = await pairFrom(port, 'WrongCode_0123456789', () => {})
  assert.equal(wrong.status, 403)
  assert.deepEqual(JSON.parse(wrong.body), { error: 'bad pair code' })
  const bad = await pairFrom(port, 42, () => {})
  assert.deepEqual([bad.status, JSON.parse(bad.body)], [403, { error: 'bad pair code' }])
  // The bridge still answers.
  assert.equal((await request({ port, path: '/favicon.ico' })).status, 204)
  void b
})
