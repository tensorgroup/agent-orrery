#!/usr/bin/env node
// The Agent Orrery bridge.
// The plugin writes snapshots to a Unix socket. Only the session user can write there.
// A browser page pairs one time, then reads snapshots over SSE on 127.0.0.1.
// TCP carries no write path.
//
// Usage: node bridge/server.mjs --socket <path> [--port <n>] [--dist <dir>] [--parent-pid <pid>]
// The first line on stdin must be {"secret":"<hex>"}. The secret never goes on the command line.
//
// On Linux, /pair accepts only a client of the same uid (see peer.mjs). The ready line says
// peerCheck: true when that check works on this host. --proc-net <dir> is for tests only:
// it reads <dir>/tcp and <dir>/tcp6 in place of /proc/net, and turns the check on off Linux.
// The WSL check reads the parent of <dir> in place of /proc. On WSL the check is off.
// The plugin never passes it.

import { lstatSync, statSync, chmodSync, readFileSync, unlinkSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { createAuth } from './auth.mjs'
import { checkHost, checkOrigin, readBody, SECURITY_HEADERS } from './guard.mjs'
import { peerCheckAvailable, peerUid } from './peer.mjs'
import { loadStatic } from './static.mjs'

const PORT_RETRY_MS = 100
const PORT_RETRY_FOR_MS = 3000
const SOCKET_RETRY_MS = 100
const SOCKET_RETRY_FOR_MS = 3000
/** A client that has more than this much unsent data is dropped. */
const CLIENT_BUFFER_MAX = 1024 * 1024
const KEEP_MS = 15_000
const IDLE_MS = Number(process.env.ORRERY_IDLE_MS) || 30_000
const PID_CHECK_MS = Number(process.env.ORRERY_PID_CHECK_MS) || 5_000

const STDIN_MS = 5_000
const STDIN_MAX = 4096

/** The socket this process made. The exit paths unlink it only while the inode is still ours. */
const own = { path: null, ino: null }

function unlinkOwnSocket() {
  // Do not call close() on the socket server: it unlinks the path whatever file is there.
  if (own.ino === null) return
  try {
    const st = lstatSync(own.path)
    if (st.isSocket() && st.ino === own.ino) unlinkSync(own.path)
  } catch {
    // The path is gone already. Nothing to do.
  }
}

/**
 * Unlink the redirect file next to our socket. Do it only when it is a regular file
 * and the socket path still holds our inode: a new bridge on the path owns the file then.
 * Call it before the socket unlink.
 */
function unlinkOwnRedirect() {
  if (own.ino === null) return
  const html = own.path.replace(/\.sock$/, '') + '.html'
  try {
    const sock = lstatSync(own.path)
    if (!sock.isSocket() || sock.ino !== own.ino) return
    if (lstatSync(html).isFile()) unlinkSync(html)
  } catch {
    // The socket or the file is gone. Nothing to do.
  }
}

function fail(message) {
  process.stderr.write(`orrery bridge: ${message}\n`)
  unlinkOwnSocket()
  process.exit(1)
}

/**
 * Read the first line of stdin. Do not wait for the end of the stream.
 * Stop with an error after 5 s or after 4 KB with no newline.
 */
function readFirstLine(stream) {
  return new Promise((resolve) => {
    let text = ''
    const timer = setTimeout(() => fail('no secret line on stdin after 5 s'), STDIN_MS)
    function done(line) {
      clearTimeout(timer)
      stream.off('data', onData)
      stream.off('end', onEnd)
      stream.destroy()
      resolve(line)
    }
    function onData(chunk) {
      text += chunk
      const nl = text.indexOf('\n')
      if (nl >= 0) done(text.slice(0, nl))
      else if (text.length > STDIN_MAX) fail('the secret line on stdin is longer than 4 KB')
    }
    function onEnd() {
      done(text)
    }
    stream.setEncoding('utf8')
    stream.on('data', onData)
    stream.on('end', onEnd)
  })
}

/** The socket folder must be a real directory, owned by this user, with mode 0700. */
function checkSocketFolder(folder) {
  let st
  try {
    st = lstatSync(folder)
  } catch (err) {
    fail(`socket folder ${folder} is not usable (${err.code})`)
  }
  if (!st.isDirectory()) fail(`socket folder ${folder} must be a real directory, not a link`)
  if (st.uid !== process.getuid()) fail(`socket folder ${folder} must be owned by the current user`)
  if ((st.mode & 0o777) !== 0o700) fail(`socket folder ${folder} must have mode 0700`)
}

/**
 * Remove an old socket file only when no process listens on it. At a reload the old
 * bridge can hold the socket for a moment, so probe a live socket again every 100 ms
 * for 3 s, then stop.
 */
async function clearStaleSocket(path) {
  const deadline = Date.now() + SOCKET_RETRY_FOR_MS
  for (;;) {
    let st
    try {
      st = lstatSync(path)
    } catch (err) {
      if (err.code === 'ENOENT') return
      fail(`cannot read ${path} (${err.code})`)
    }
    if (!st.isSocket()) fail(`${path} exists and is not a socket`)
    const result = await new Promise((resolve) => {
      const probe = net.connect(path)
      probe.once('connect', () => {
        probe.destroy()
        resolve('live')
      })
      probe.once('error', (err) => resolve(err.code))
    })
    if (result === 'live') {
      if (Date.now() + SOCKET_RETRY_MS > deadline) fail(`socket ${path} is in use by another bridge`)
      await new Promise((r) => setTimeout(r, SOCKET_RETRY_MS))
      continue
    }
    if (result === 'ECONNREFUSED') {
      unlinkSync(path)
      return
    }
    if (result !== 'ENOENT') fail(`cannot probe ${path} (${result})`)
    return
  }
}

function listenTcp(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve(server.address().port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, '127.0.0.1')
  })
}

/** Use the saved port when possible. Retry a busy port for 3 s, then take a new one. */
async function listenWithRetry(server, port) {
  if (port === undefined) return { port: await listenTcp(server, 0), rotated: false }
  const deadline = Date.now() + PORT_RETRY_FOR_MS
  for (;;) {
    try {
      return { port: await listenTcp(server, port), rotated: false }
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err
      if (Date.now() + PORT_RETRY_MS > deadline) break
      await new Promise((r) => setTimeout(r, PORT_RETRY_MS))
    }
  }
  return { port: await listenTcp(server, 0), rotated: true }
}

function send(res, status, body, headers = {}) {
  const extra = body === undefined ? {} : { 'Content-Type': 'application/json' }
  res.writeHead(status, { ...SECURITY_HEADERS, ...extra, ...headers })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

/** Send an error for a failed body read. A 413 also closes the connection. */
function sendBodyError(res, err) {
  if (err.code === 413) send(res, 413, { error: 'body too large' }, { Connection: 'close' })
  else send(res, 400, { error: 'bad request' })
}

async function readJson(req) {
  const text = await readBody(req)
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error('bad JSON'), { code: 400 })
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      socket: { type: 'string' },
      port: { type: 'string' },
      dist: { type: 'string' },
      'parent-pid': { type: 'string' },
      'proc-net': { type: 'string' },
    },
    strict: true,
  })
  const socketPath = values.socket
  if (!socketPath) fail('--socket <path> is required')
  const savedPort = values.port === undefined ? undefined : Number(values.port)
  if (savedPort !== undefined && !(Number.isInteger(savedPort) && savedPort > 0 && savedPort < 65536)) {
    fail(`--port must be a port number, not ${values.port}`)
  }
  const parentPid = values['parent-pid'] === undefined ? undefined : Number(values['parent-pid'])
  if (parentPid !== undefined && !(Number.isInteger(parentPid) && parentPid > 0)) {
    fail(`--parent-pid must be a process id, not ${values['parent-pid']}`)
  }

  let secret
  try {
    secret = JSON.parse(await readFirstLine(process.stdin)).secret
  } catch {
    secret = undefined
  }
  if (typeof secret !== 'string' || secret.length === 0) fail('stdin must start with {"secret":"<hex>"}')

  checkSocketFolder(dirname(socketPath))
  await clearStaleSocket(socketPath)

  const auth = createAuth({ secret })
  const files = loadStatic(values.dist ?? '')
  const clients = new Set()
  let lastSnapshot = null
  let tcpPort = 0
  /** Set after the listen. While it is true, /pair needs a client of this uid. */
  let peerCheck = false
  const procNet = values['proc-net'] ?? '/proc/net'

  function shutdown(code = 0) {
    unlinkOwnRedirect()
    unlinkOwnSocket()
    process.exit(code)
  }

  let idleTimer
  function resetIdle() {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => shutdown(), IDLE_MS)
  }

  /** Write to every SSE client. Drop a client that is closed, or that does not read (over 1 MB unsent). */
  function broadcast(text) {
    for (const res of clients) {
      if (res.destroyed || res.writableEnded || res.writableLength > CLIENT_BUFFER_MAX) {
        clients.delete(res)
        if (!res.destroyed) res.destroy()
        continue
      }
      res.write(text)
    }
  }

  async function onSocketRequest(req, res) {
    const path = (req.url ?? '').split('?')[0]
    if (req.method === 'POST' && path === '/snapshot') {
      let body
      try {
        body = await readJson(req)
      } catch (err) {
        return sendBodyError(res, err)
      }
      lastSnapshot = JSON.stringify(body)
      resetIdle()
      broadcast(`event: snapshot\ndata: ${lastSnapshot}\n\n`)
      return send(res, 204)
    }
    if (req.method === 'POST' && path === '/pair-code') {
      req.resume()
      return send(res, 200, { code: auth.newPairCode() })
    }
    req.resume()
    return send(res, 404, { error: 'not found' })
  }

  async function onTcpRequest(req, res) {
    const host = req.headers.host
    if (!checkHost(host, tcpPort)) {
      req.resume()
      return send(res, 421, { error: 'bad host' })
    }
    if (!checkOrigin(req.headers.origin, host)) {
      req.resume()
      return send(res, 403, { error: 'foreign origin' })
    }
    const url = req.url ?? ''
    const q = url.indexOf('?')
    const path = q < 0 ? url : url.slice(0, q)
    const query = new URLSearchParams(q < 0 ? '' : url.slice(q + 1))

    if (req.method === 'POST' && path === '/pair') {
      let body
      try {
        body = await readJson(req)
      } catch (err) {
        return sendBodyError(res, err)
      }
      // A wrong code gets its answer before any /proc read, so a request with no live code costs little.
      if (!auth.isLive(body?.code)) return send(res, 403, { error: 'bad pair code' })
      // Check the user before the code is used: another user must not use up the code.
      // peerUid is synchronous, so the code is still live at redeem.
      if (peerCheck && peerUid(req.socket, readFileSync, procNet) !== process.getuid()) {
        return send(res, 403, { error: 'not the same user' })
      }
      const ticket = auth.redeem(body?.code)
      if (ticket === null) return send(res, 403, { error: 'bad pair code' })
      return send(res, 200, { ticket })
    }

    req.resume()
    if (req.method !== 'GET') return send(res, 404, { error: 'not found' })

    if (path === '/events') {
      if (!auth.checkTicket(query.get('t'))) return send(res, 401, { error: 'bad ticket' })
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
      })
      res.write('retry: 1000\n\n')
      if (lastSnapshot !== null) res.write(`event: snapshot\ndata: ${lastSnapshot}\n\n`)
      clients.add(res)
      res.on('close', () => clients.delete(res))
      res.on('error', () => clients.delete(res))
      return
    }
    if (path === '/favicon.ico') return send(res, 204)
    const file = files.get(path)
    if (!file) return send(res, 404, { error: 'not found' })
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': file.type, 'Content-Length': file.body.length })
    res.end(file.body)
  }

  /** No request may crash the bridge. */
  function safe(handler) {
    return (req, res) => {
      handler(req, res).catch(() => {
        if (!res.headersSent) send(res, 500, { error: 'internal error' })
        else res.destroy()
      })
    }
  }

  const socketServer = http.createServer(safe(onSocketRequest))
  const tcpServer = http.createServer(safe(onTcpRequest))

  // Create the socket file with mode 0600 from the start, then set it again to be sure.
  const oldMask = process.umask(0o177)
  try {
    await new Promise((resolve, reject) => {
      socketServer.once('error', reject)
      socketServer.listen(socketPath, resolve)
    })
  } catch (err) {
    fail(`cannot listen on ${socketPath} (${err.code})`)
  } finally {
    process.umask(oldMask)
  }
  chmodSync(socketPath, 0o600)
  own.path = socketPath
  own.ino = statSync(socketPath).ino

  process.on('SIGTERM', () => shutdown())
  process.on('SIGINT', () => shutdown())
  process.on('SIGHUP', () => shutdown())
  resetIdle()

  let bound
  try {
    bound = await listenWithRetry(tcpServer, savedPort)
  } catch (err) {
    fail(`cannot listen on 127.0.0.1 (${err.code})`)
  }
  tcpPort = bound.port
  peerCheck = (process.platform === 'linux' || values['proc-net'] !== undefined) && peerCheckAvailable(tcpPort, readFileSync, procNet)

  setInterval(() => broadcast(': keep\n\n'), KEEP_MS).unref()

  if (parentPid !== undefined) {
    setInterval(() => {
      try {
        process.kill(parentPid, 0)
      } catch (err) {
        if (err.code === 'ESRCH') shutdown()
      }
    }, PID_CHECK_MS).unref()
  }

  process.stdout.write(JSON.stringify({ port: tcpPort, socket: socketPath, rotated: bound.rotated, peerCheck }) + '\n')
}

// fail() also unlinks our socket when it exists.
main().catch((err) => fail(err?.message ?? String(err)))
