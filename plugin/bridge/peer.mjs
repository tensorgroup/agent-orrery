// The same-user check for /pair on Linux.
// /proc/net/tcp and /proc/net/tcp6 list every TCP socket on the host with the uid that made it.
// Every user can read them. The bridge finds the client's end of a connection there
// and compares its uid with its own. A row that is not there, or a file that cannot be read,
// gives null, and the caller refuses the request (fail closed).

import { readFileSync } from 'node:fs'
import net from 'node:net'
import { dirname, join } from 'node:path'

const ESTABLISHED = 0x01
const LISTEN = 0x0a

/**
 * One address in the canonical text form: dotted IPv4, or compressed lowercase IPv6.
 * An IPv4-mapped IPv6 address becomes the plain IPv4 address. Anything else gives null.
 */
function canonical(addr) {
  if (typeof addr !== 'string') return null
  if (net.isIPv4(addr)) return addr
  if (!net.isIPv6(addr)) return null
  // The URL parser compresses IPv6 text. It writes the IPv4 part of ::ffff:a.b.c.d as hex.
  // It refuses some valid text, such as a zone id (fe80::1%eth0): that gives null.
  let host
  try {
    host = new URL(`http://[${addr}]/`).hostname.slice(1, -1)
  } catch {
    return null
  }
  const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (m === null) return host
  const hi = parseInt(m[1], 16)
  const lo = parseInt(m[2], 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}

/** Decode one 32-bit word of the kernel's hex: the kernel prints it in host (little-endian) byte order. */
function wordBytes(hex8) {
  const w = parseInt(hex8, 16)
  return [w & 255, (w >>> 8) & 255, (w >>> 16) & 255, w >>> 24]
}

/** Decode `ADDR:PORT`. ADDR is 8 hex digits for IPv4 and 32 for IPv6. PORT is 4 hex digits, big-endian. */
function decodeEnd(text, v6) {
  const m = (v6 ? /^([0-9A-Fa-f]{32}):([0-9A-Fa-f]{4})$/ : /^([0-9A-Fa-f]{8}):([0-9A-Fa-f]{4})$/).exec(text)
  if (m === null) return null
  const port = parseInt(m[2], 16)
  if (!v6) return { addr: wordBytes(m[1]).join('.'), port }
  const bytes = []
  for (let i = 0; i < 32; i += 8) bytes.push(...wordBytes(m[1].slice(i, i + 8)))
  const groups = []
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16))
  return { addr: canonical(groups.join(':')), port }
}

/**
 * Parse the text of /proc/net/tcp (v6 false) or /proc/net/tcp6 (v6 true).
 * Columns: sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode ...
 * The header and any row that does not parse are skipped.
 */
export function parseProcNetTcp(text, v6) {
  const rows = []
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (f.length < 10 || !/^\d+:$/.test(f[0])) continue
    const local = decodeEnd(f[1], v6)
    const remote = decodeEnd(f[2], v6)
    if (local === null || remote === null || local.addr === null || remote.addr === null) continue
    if (!/^[0-9A-Fa-f]{2}$/.test(f[3]) || !/^\d+$/.test(f[7])) continue
    rows.push({ local, remote, state: parseInt(f[3], 16), uid: Number(f[7]) })
  }
  return rows
}

/** The rows of tcp and tcp6 in `dir`. The tcp file must be readable. A missing tcp6 (IPv6 off) adds no rows. */
function readRows(read, dir) {
  const rows = parseProcNetTcp(String(read(`${dir}/tcp`, 'utf8')), false)
  let v6 = ''
  try {
    v6 = String(read(`${dir}/tcp6`, 'utf8'))
  } catch {
    // No IPv6 rows. A row that is not read cannot match, so this cannot let a request in.
  }
  return rows.concat(parseProcNetTcp(v6, true))
}

/**
 * The uid of the process that owns the client's end of `sock`, a socket the bridge accepted.
 * The client's row has local = the client's address and port, remote = the bridge's address and port,
 * and state ESTABLISHED. A closed client leaves a TIME_WAIT row with uid 0, so other states do not count.
 * Null when no row matches, when rows disagree on the uid, or when the tcp file cannot be read.
 */
export function peerUid(sock, read = readFileSync, dir = '/proc/net') {
  const client = canonical(sock.remoteAddress)
  const bridge = canonical(sock.localAddress)
  if (client === null || bridge === null) return null
  let rows
  try {
    rows = readRows(read, dir)
  } catch {
    return null
  }
  const uids = new Set()
  for (const r of rows) {
    if (r.state !== ESTABLISHED) continue
    if (r.local.addr !== client || r.local.port !== sock.remotePort) continue
    if (r.remote.addr !== bridge || r.remote.port !== sock.localPort) continue
    uids.add(r.uid)
  }
  return uids.size === 1 ? [...uids][0] : null
}

/**
 * True on WSL. There a Windows browser reaches the bridge through a relay that runs as root,
 * or that leaves no client row, so the same-user check would refuse every pairing.
 * `proc` is the /proc folder. A file that cannot be read counts as "not WSL".
 */
export function isWsl(read = readFileSync, proc = '/proc') {
  try {
    if (/microsoft|wsl/i.test(String(read(join(proc, 'sys/kernel/osrelease'), 'utf8')))) return true
  } catch {
    // Not there. Try the interop files.
  }
  for (const name of ['WSLInterop', 'WSLInterop-late']) {
    try {
      read(join(proc, 'sys/fs/binfmt_misc', name), 'utf8')
      return true
    } catch {
      // Not there.
    }
  }
  return false
}

/**
 * False on WSL (see isWsl; the /proc folder is the parent of `dir`).
 * Else true only when `${dir}/tcp` can be read and holds the bridge's own listening socket
 * (127.0.0.1:port, state LISTEN) with this process's uid. Then the check above can work on this host.
 */
export function peerCheckAvailable(port, read = readFileSync, dir = '/proc/net') {
  if (isWsl(read, dirname(dir))) return false
  let rows
  try {
    rows = parseProcNetTcp(String(read(`${dir}/tcp`, 'utf8')), false)
  } catch {
    return false
  }
  return rows.some(
    (r) => r.state === LISTEN && r.local.addr === '127.0.0.1' && r.local.port === port && r.uid === process.getuid(),
  )
}
