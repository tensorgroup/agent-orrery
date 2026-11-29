import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isWsl, parseProcNetTcp, peerUid, peerCheckAvailable } from '../../plugin/bridge/peer.mjs'

// Copied from a real Linux host (docker node:22, linux/aarch64, uid 1000).
// IPv4 loopback: a server on 127.0.0.1:45307 (B0FB), a client on 127.0.0.1:46782 (B6BE).
// A dual-stack server on [::]:37999 (946F), with an IPv4 client on 127.0.0.1:56242 (DBB2).
const TCP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:B0FB 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 17842 1 0000000000000000 100 0 0 10 0
   1: 0100007F:B6BE 0100007F:B0FB 01 00000000:00000000 00:00000000 00000000  1000        0 17845 2 0000000000000000 20 0 0 10 -1
   2: 0100007F:DBB2 0100007F:946F 01 00000000:00000000 00:00000000 00000000  1000        0 17849 2 0000000000000000 20 0 0 10 -1
   3: 0100007F:B0FB 0100007F:B6BE 01 00000000:00000000 00:00000000 00000000  1000        0 17846 1 0000000000000000 20 0 0 10 -1
`
// IPv6 loopback: a server on [::1]:43237 (A8E5), a client on [::1]:57482 (E08A).
// Row 4 is the dual-stack server's end of the IPv4 connection, as an IPv4-mapped address.
const TCP6 = `  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000001000000:A8E5 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 17843 1 0000000000000000 100 0 0 10 0
   1: 00000000000000000000000000000000:946F 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 17844 1 0000000000000000 100 0 0 10 0
   2: 00000000000000000000000001000000:E08A 00000000000000000000000001000000:A8E5 01 00000000:00000000 00:00000000 00000000  1000        0 17847 2 0000000000000000 20 0 0 10 -1
   3: 00000000000000000000000001000000:A8E5 00000000000000000000000001000000:E08A 01 00000000:00000000 00:00000000 00000000  1000        0 17848 1 0000000000000000 20 0 0 10 -1
   4: 0000000000000000FFFF00000100007F:946F 0000000000000000FFFF00000100007F:DBB2 01 00000000:00000000 00:00000000 00000000  1000        0 17850 1 0000000000000000 20 0 0 10 -1
`
// A client that sent and closed at once (same host): TIME_WAIT, and the kernel prints uid 0.
const TIME_WAIT = '   1: 0100007F:A58A 0100007F:AB99 06 00000000:00000000 03:0000175C 00000000     0        0 0 3 0000000000000000\n'

/** A reader for a fake /proc/net folder. A missing name throws ENOENT, as readFileSync does. */
function reader(files, dir = '/proc/net') {
  const calls = []
  const read = (path) => {
    calls.push(path)
    const name = path.startsWith(dir + '/') ? path.slice(dir.length + 1) : null
    if (name === null || !(name in files)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return files[name]
  }
  read.calls = calls
  return read
}

test('parseProcNetTcp decodes IPv4 loopback rows', () => {
  const rows = parseProcNetTcp(TCP, false)
  assert.equal(rows.length, 4)
  assert.deepEqual(rows[0], { local: { addr: '127.0.0.1', port: 45307 }, remote: { addr: '0.0.0.0', port: 0 }, state: 0x0a, uid: 1000 })
  assert.deepEqual(rows[1], { local: { addr: '127.0.0.1', port: 46782 }, remote: { addr: '127.0.0.1', port: 45307 }, state: 0x01, uid: 1000 })
})

test('parseProcNetTcp decodes IPv6 loopback rows and IPv4-mapped rows', () => {
  const rows = parseProcNetTcp(TCP6, true)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows[0], { local: { addr: '::1', port: 43237 }, remote: { addr: '::', port: 0 }, state: 0x0a, uid: 1000 })
  assert.deepEqual(rows[2], { local: { addr: '::1', port: 57482 }, remote: { addr: '::1', port: 43237 }, state: 0x01, uid: 1000 })
  // An IPv4-mapped address decodes to the plain IPv4 address, as Node reports it for an IPv4 socket.
  assert.deepEqual(rows[4], { local: { addr: '127.0.0.1', port: 37999 }, remote: { addr: '127.0.0.1', port: 56242 }, state: 0x01, uid: 1000 })
})

test('parseProcNetTcp decodes a TIME_WAIT row with uid 0', () => {
  assert.deepEqual(parseProcNetTcp(TIME_WAIT, false), [
    { local: { addr: '127.0.0.1', port: 42378 }, remote: { addr: '127.0.0.1', port: 43929 }, state: 0x06, uid: 0 },
  ])
})

test('parseProcNetTcp skips the header and bad rows', () => {
  const bad = [
    '   0: 0100007F:B0FB 0100007F:B6BE 01 0:0 0:0 0 abc 0 1', // uid is not a number
    '   0: 0100007F 0100007F:B6BE 01 0:0 0:0 0 1000 0 1', // no port
    '   0: 0100007G:B0FB 0100007F:B6BE 01 0:0 0:0 0 1000 0 1', // not hex
    '   0: 00000000000000000000000001000000:A8E5 0100007F:B6BE 01 0:0 0:0 0 1000 0 1', // IPv6 width in the IPv4 file
    '   0: 0100007F:B0FB', // too short
  ].join('\n')
  assert.deepEqual(parseProcNetTcp(bad, false), [])
  assert.deepEqual(parseProcNetTcp('', true), [])
})

// The bridge sees the client as remote and itself as local.
const sock4 = { remoteAddress: '127.0.0.1', remotePort: 46782, localAddress: '127.0.0.1', localPort: 45307 }

test("peerUid returns the uid of the client's end of the connection", () => {
  const read = reader({ tcp: TCP, tcp6: TCP6 })
  assert.equal(peerUid(sock4, read), 1000)
  assert.deepEqual(read.calls, ['/proc/net/tcp', '/proc/net/tcp6'])
})

test('peerUid finds an IPv6 client and an IPv4 client of a dual-stack server', () => {
  const read = reader({ tcp: TCP, tcp6: TCP6 })
  assert.equal(peerUid({ remoteAddress: '::1', remotePort: 57482, localAddress: '::1', localPort: 43237 }, read), 1000)
  assert.equal(peerUid({ remoteAddress: '::ffff:127.0.0.1', remotePort: 56242, localAddress: '::ffff:127.0.0.1', localPort: 37999 }, read), 1000)
})

test("peerUid does not take the server's own end of the connection", () => {
  // Only row 3 is there: local is the bridge, remote is the client. Its uid is the bridge's uid.
  const serverEnd = TCP.split('\n').filter((l, i) => i === 0 || l.includes(' 3: ')).join('\n')
  assert.equal(peerUid(sock4, reader({ tcp: serverEnd, tcp6: '' })), null)
})

test('peerUid uses the folder it is given', () => {
  const read = reader({ tcp: TCP, tcp6: TCP6 }, '/fixture')
  assert.equal(peerUid(sock4, read, '/fixture'), 1000)
  assert.deepEqual(read.calls, ['/fixture/tcp', '/fixture/tcp6'])
})

test('peerUid returns null when no row matches', () => {
  const read = reader({ tcp: TCP, tcp6: TCP6 })
  assert.equal(peerUid({ ...sock4, remotePort: 1 }, read), null)
  assert.equal(peerUid({ ...sock4, localPort: 1 }, read), null)
  assert.equal(peerUid({ ...sock4, remoteAddress: '127.0.0.2' }, read), null)
  assert.equal(peerUid({ ...sock4, remoteAddress: undefined }, read), null)
})

test('peerUid ignores a row that is not ESTABLISHED, such as TIME_WAIT with uid 0', () => {
  const sock = { remoteAddress: '127.0.0.1', remotePort: 42378, localAddress: '127.0.0.1', localPort: 43929 }
  assert.equal(peerUid(sock, reader({ tcp: TIME_WAIT, tcp6: '' })), null)
})

test('peerUid returns null when two rows match with different uids', () => {
  const twin = TCP + '   9: 0100007F:B6BE 0100007F:B0FB 01 00000000:00000000 00:00000000 00000000  1001        0 1 2 0\n'
  assert.equal(peerUid(sock4, reader({ tcp: twin, tcp6: '' })), null)
})

test('peerUid returns null when the tcp file cannot be read', () => {
  assert.equal(peerUid(sock4, reader({ tcp6: TCP6 })), null)
  const throws = () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) }
  assert.equal(peerUid(sock4, throws), null)
})

test('peerUid still finds an IPv4 row when there is no tcp6 file (IPv6 off)', () => {
  assert.equal(peerUid(sock4, reader({ tcp: TCP })), 1000)
})

test("peerCheckAvailable is true only when tcp holds the bridge's listening row with its uid", () => {
  const uid = process.getuid()
  const listen = (port, u = uid, st = '0A') =>
    `   0: 0100007F:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  ${u}        0 1 1 0\n`
  const header = TCP.split('\n')[0] + '\n'
  assert.equal(peerCheckAvailable(4100, reader({ tcp: header + listen(4100) })), true)
  assert.equal(peerCheckAvailable(4100, reader({ tcp: header + listen(4101) })), false)
  assert.equal(peerCheckAvailable(4100, reader({ tcp: header + listen(4100, uid + 1) })), false)
  assert.equal(peerCheckAvailable(4100, reader({ tcp: header + listen(4100, uid, '01') })), false)
  assert.equal(peerCheckAvailable(4100, reader({ tcp: header })), false)
  assert.equal(peerCheckAvailable(4100, reader({})), false)
  const read = reader({ tcp: header + listen(4100) }, '/fixture')
  assert.equal(peerCheckAvailable(4100, read, '/fixture'), true)
  // The other reads are the WSL check, in the parent folder.
  assert.deepEqual(read.calls.filter((p) => p.endsWith('/tcp')), ['/fixture/tcp'])
  assert.ok(read.calls.filter((p) => !p.endsWith('/tcp')).every((p) => p.startsWith('/sys/')))
})

test('peerUid returns null for an address that does not parse, such as IPv6 with a zone id', () => {
  const read = reader({ tcp: TCP, tcp6: TCP6 })
  assert.equal(peerUid({ ...sock4, remoteAddress: 'fe80::1%eth0' }, read), null)
  assert.equal(peerUid({ ...sock4, localAddress: 'fe80::1%eth0' }, read), null)
})

/** A reader for fake files by full path. A missing path throws ENOENT. */
function files(map) {
  const calls = []
  const read = (path) => {
    calls.push(path)
    if (!(path in map)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return map[path]
  }
  read.calls = calls
  return read
}

test('isWsl reads osrelease and WSLInterop under the given /proc folder', () => {
  assert.equal(isWsl(files({ '/p/sys/kernel/osrelease': '5.15.167.4-microsoft-standard-WSL2\n' }), '/p'), true)
  assert.equal(isWsl(files({ '/p/sys/kernel/osrelease': '4.4.0-19041-Microsoft\n' }), '/p'), true)
  assert.equal(isWsl(files({ '/p/sys/kernel/osrelease': '6.8.0-49-generic\n', '/p/sys/fs/binfmt_misc/WSLInterop': 'enabled\n' }), '/p'), true)
  assert.equal(isWsl(files({ '/p/sys/kernel/osrelease': '6.8.0-49-generic\n', '/p/sys/fs/binfmt_misc/WSLInterop-late': 'enabled\n' }), '/p'), true)
  assert.equal(isWsl(files({ '/p/sys/kernel/osrelease': '6.8.0-49-generic\n' }), '/p'), false)
  assert.equal(isWsl(files({}), '/p'), false)
  const read = files({})
  isWsl(read)
  assert.ok(read.calls.every((p) => p.startsWith('/proc/sys/')))
})

test('peerCheckAvailable is false on WSL, with a good listening row', () => {
  const header = TCP.split('\n')[0] + '\n'
  const row = `   0: 0100007F:1004 00000000:0000 0A 00000000:00000000 00:00000000 00000000  ${process.getuid()}        0 1 1 0\n`
  const host = { '/proc/net/tcp': header + row, '/proc/sys/kernel/osrelease': '6.8.0-49-generic\n' }
  assert.equal(peerCheckAvailable(4100, files(host)), true)
  const wsl = { ...host, '/proc/sys/kernel/osrelease': '5.15.167.4-microsoft-standard-WSL2\n' }
  assert.equal(peerCheckAvailable(4100, files(wsl)), false)
  // The /proc folder is the parent of the folder it is given.
  const fixture = { '/f/net/tcp': header + row, '/f/sys/kernel/osrelease': '5.15.167.4-microsoft-standard-WSL2\n' }
  assert.equal(peerCheckAvailable(4100, files(fixture), '/f/net'), false)
})
