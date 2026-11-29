// Pairing codes and read tickets for the bridge.
// A pair code works one time and only for 60 s.
// A ticket is "<nonce>.<hex HMAC-SHA256(secret, nonce)>".
// The bridge keeps no ticket list. A restart with the same secret accepts old tickets.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const CODE_LIFE_MS = 60_000
const MAX_LIVE_CODES = 16
const TOKEN_BYTES = 32
const NONCE_BYTES = 16
/** A code is base64url text. A string of another shape is never a live code. */
const CODE_RE = /^[A-Za-z0-9_-]{1,128}$/

function digest(text) {
  return createHash('sha256').update(text).digest()
}

export function createAuth({ secret, now = Date.now }) {
  if (typeof secret !== 'string' || secret.length === 0) throw new Error('createAuth needs a secret')

  /** Live codes, oldest first. Each entry holds the code digest and its birth time. */
  let codes = []

  function sign(nonce) {
    return createHmac('sha256', secret).update(nonce).digest('hex')
  }

  function dropExpired() {
    const t = now()
    codes = codes.filter((c) => t - c.born < CODE_LIFE_MS)
  }

  function newPairCode() {
    dropExpired()
    const code = randomBytes(TOKEN_BYTES).toString('base64url')
    codes.push({ hash: digest(code), born: now() })
    while (codes.length > MAX_LIVE_CODES) codes.shift()
    return code
  }

  /** The index of a live code, or -1. */
  function find(code) {
    if (typeof code !== 'string' || !CODE_RE.test(code)) return -1
    dropExpired()
    // Compare against all live codes. Do not stop at the first match.
    // The digests have the same length, so timingSafeEqual does not throw.
    const hash = digest(code)
    let hit = -1
    for (let i = 0; i < codes.length; i++) {
      if (timingSafeEqual(hash, codes[i].hash)) hit = i
    }
    return hit
  }

  /** True when the code is live. It does not use up the code. */
  function isLive(code) {
    return find(code) >= 0
  }

  function redeem(code) {
    const hit = find(code)
    if (hit < 0) return null
    codes.splice(hit, 1)
    const nonce = randomBytes(NONCE_BYTES).toString('base64url')
    return `${nonce}.${sign(nonce)}`
  }

  function checkTicket(ticket) {
    if (typeof ticket !== 'string') return false
    const dot = ticket.indexOf('.')
    if (dot <= 0) return false
    const nonce = ticket.slice(0, dot)
    const mac = Buffer.from(ticket.slice(dot + 1))
    const want = Buffer.from(sign(nonce))
    if (mac.length !== want.length) return false
    return timingSafeEqual(mac, want)
  }

  return { newPairCode, isLive, redeem, checkTicket }
}
