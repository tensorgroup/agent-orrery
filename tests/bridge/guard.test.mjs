import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { checkHost, checkOrigin, SECURITY_HEADERS, readBody } from '../../plugin/bridge/guard.mjs'

test('checkHost accepts only the loopback names with the right port', () => {
  assert.equal(checkHost('127.0.0.1:4100', 4100), true)
  assert.equal(checkHost('localhost:4100', 4100), true)
  assert.equal(checkHost('evil.com:4100', 4100), false)
  assert.equal(checkHost('127.0.0.1:4101', 4100), false)
  assert.equal(checkHost(undefined, 4100), false)
})

test('checkOrigin accepts an absent origin and the page origin only', () => {
  assert.equal(checkOrigin(undefined, '127.0.0.1:4100'), true)
  assert.equal(checkOrigin('http://127.0.0.1:4100', '127.0.0.1:4100'), true)
  assert.equal(checkOrigin('http://localhost:4100', '127.0.0.1:4100'), false)
  assert.equal(checkOrigin('http://evil.com', '127.0.0.1:4100'), false)
  assert.equal(checkOrigin('null', '127.0.0.1:4100'), false)
})

test('SECURITY_HEADERS has the exact values', () => {
  assert.deepEqual(SECURITY_HEADERS, {
    'Content-Security-Policy': "default-src 'self'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  })
})

test('readBody returns the body under the limit', async () => {
  const body = await readBody(Readable.from([Buffer.from('{"a":'), Buffer.from('1}')]))
  assert.equal(body, '{"a":1}')
})

test('readBody rejects over 256 KB with code 413', async () => {
  const chunk = Buffer.alloc(65536, 0x61)
  const req = Readable.from([chunk, chunk, chunk, chunk, Buffer.from('x')])
  await assert.rejects(readBody(req), (err) => err.code === 413)
})

test('readBody accepts exactly 256 KB', async () => {
  const body = await readBody(Readable.from([Buffer.alloc(262144, 0x61)]))
  assert.equal(body.length, 262144)
})
