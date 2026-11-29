import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAuth } from '../../plugin/bridge/auth.mjs'

const SECRET = 'a'.repeat(64)

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

test('a pair code redeems once', () => {
  const auth = createAuth({ secret: SECRET })
  const code = auth.newPairCode()
  const ticket = auth.redeem(code)
  assert.equal(typeof ticket, 'string')
  assert.equal(auth.checkTicket(ticket), true)
  assert.equal(auth.redeem(code), null)
})

test('a pair code expires after 60 s', () => {
  const c = clock()
  const auth = createAuth({ secret: SECRET, now: c.now })
  const early = auth.newPairCode()
  const late = auth.newPairCode()
  c.advance(59_999)
  assert.notEqual(auth.redeem(early), null)
  c.advance(2)
  assert.equal(auth.redeem(late), null)
})

test('at most 16 codes live', () => {
  const auth = createAuth({ secret: SECRET })
  const codes = Array.from({ length: 17 }, () => auth.newPairCode())
  assert.equal(auth.redeem(codes[0]), null)
  for (const code of codes.slice(1)) assert.notEqual(auth.redeem(code), null)
})

test('a ticket survives a restart with the same secret', () => {
  const first = createAuth({ secret: SECRET })
  const ticket = first.redeem(first.newPairCode())
  const second = createAuth({ secret: SECRET })
  assert.equal(second.checkTicket(ticket), true)
})

test('a ticket fails with another secret', () => {
  const first = createAuth({ secret: SECRET })
  const ticket = first.redeem(first.newPairCode())
  const other = createAuth({ secret: 'b'.repeat(64) })
  assert.equal(other.checkTicket(ticket), false)
  assert.equal(other.checkTicket(''), false)
  assert.equal(other.checkTicket('no-dot'), false)
  assert.equal(other.checkTicket(ticket.replace(/.$/, (ch) => (ch === '0' ? '1' : '0'))), false)
})

test('two pairings give different tickets', () => {
  const auth = createAuth({ secret: SECRET })
  const a = auth.redeem(auth.newPairCode())
  const b = auth.redeem(auth.newPairCode())
  assert.notEqual(a, b)
  assert.equal(auth.checkTicket(a), true)
  assert.equal(auth.checkTicket(b), true)
})

test('codes and nonces have 128 bits or more', () => {
  const auth = createAuth({ secret: SECRET })
  const code = auth.newPairCode()
  assert.match(code, /^[A-Za-z0-9_-]+$/)
  assert.ok(Buffer.from(code, 'base64url').length >= 16)
  const ticket = auth.redeem(code)
  const [nonce, mac] = ticket.split('.')
  assert.ok(Buffer.from(nonce, 'base64url').length >= 16)
  assert.match(mac, /^[0-9a-f]{64}$/)
})

test('isLive is true for a live code, does not use it up, and is false after 60 s or after redeem', () => {
  const c = clock()
  const auth = createAuth({ secret: SECRET, now: c.now })
  const code = auth.newPairCode()
  assert.equal(auth.isLive(code), true)
  assert.equal(auth.isLive(code), true)
  assert.notEqual(auth.redeem(code), null)
  assert.equal(auth.isLive(code), false)
  const old = auth.newPairCode()
  c.advance(60_000)
  assert.equal(auth.isLive(old), false)
})

test('isLive is false for a wrong code and for a code of a bad shape', () => {
  const auth = createAuth({ secret: SECRET })
  const code = auth.newPairCode()
  assert.equal(auth.isLive(code.slice(1)), false)
  for (const bad of [undefined, null, 42, '', 'a b', 'x'.repeat(129), code + '!']) assert.equal(auth.isLive(bad), false)
  assert.equal(auth.redeem(code) !== null, true)
})
