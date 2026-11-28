// Request checks for the bridge: Host, Origin, headers and body size.

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'self'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
})

/** Accept only the loopback names with the bridge port. This stops DNS rebinding. */
export function checkHost(host, port) {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

/** Accept a request with no Origin, or with the origin of the page itself. */
export function checkOrigin(origin, host) {
  if (origin === undefined) return true
  return origin === `http://${host}`
}

/**
 * Read the full body as a UTF-8 string.
 * Reject with code 413 when the body is larger than the limit.
 * After a 413, the function reads and discards the remaining data.
 */
export function readBody(req, limit = 262144) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false

    function finish(err, value) {
      if (done) return
      done = true
      if (err) reject(err)
      else resolve(value)
    }

    req.on('data', (chunk) => {
      if (done) return
      size += chunk.length
      if (size > limit) {
        const err = new Error('body too large')
        err.code = 413
        chunks.length = 0
        finish(err)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')))
    req.on('error', (err) => finish(err))
    req.on('aborted', () => finish(Object.assign(new Error('request aborted'), { code: 400 })))
  })
}
