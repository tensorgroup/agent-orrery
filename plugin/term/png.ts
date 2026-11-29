// A small PNG encoder for the pane picture. The host takes PNG bytes, and the terminal
// decodes them, so the picture costs far fewer bytes on the terminal stream than raw RGBA.
// Each row uses the Sub filter (each byte less the byte of the pixel to its left), so flat
// sky turns into runs of zeros. Deflate then codes the runs as matches at distance 1 with
// the fixed Huffman codes. No LZ77 search: the cost is linear in the bytes.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** The deflate length codes: for each match length 3..258, its code, extra bit count and extra value. */
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const LEN_CODE = new Uint16Array(259)
const LEN_XBITS = new Uint8Array(259)
const LEN_XVAL = new Uint16Array(259)
for (let i = 0; i < LEN_BASE.length; i++) {
  const top = i + 1 < LEN_BASE.length ? LEN_BASE[i + 1]! : 259
  for (let len = LEN_BASE[i]!; len < top && len <= 258; len++) {
    LEN_CODE[len] = 257 + i
    LEN_XBITS[len] = LEN_EXTRA[i]!
    LEN_XVAL[len] = len - LEN_BASE[i]!
  }
}

/** Writes bits least significant first, as deflate packs them. */
class Bits {
  buf: Uint8Array
  n = 0
  private acc = 0
  private count = 0
  constructor(size: number) {
    this.buf = new Uint8Array(Math.max(64, size))
  }
  private push(byte: number) {
    if (this.n === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2)
      next.set(this.buf)
      this.buf = next
    }
    this.buf[this.n++] = byte
  }
  /** Write n bits of v, low bit first. */
  write(v: number, n: number) {
    this.acc |= v << this.count
    this.count += n
    while (this.count >= 8) {
      this.push(this.acc & 0xff)
      this.acc >>>= 8
      this.count -= 8
    }
  }
  flush() {
    if (this.count > 0) this.push(this.acc & 0xff)
    this.acc = 0
    this.count = 0
  }
}

/**
 * The fixed-Huffman codes of the literal and length symbols 0..287, bit-reversed for the
 * low-bit-first writer, with their lengths. A table lookup replaces a per-bit loop.
 */
const SYM_CODE = new Uint16Array(288)
const SYM_BITS = new Uint8Array(288)
for (let s = 0; s < 288; s++) {
  const [c, n] = s < 144 ? [0x30 + s, 8] : s < 256 ? [0x190 + (s - 144), 9] : s < 280 ? [s - 256, 7] : [0xc0 + (s - 280), 8]
  let r = 0
  for (let i = 0; i < n; i++) r |= ((c >> i) & 1) << (n - 1 - i)
  SYM_CODE[s] = r
  SYM_BITS[s] = n
}

/** A fixed-Huffman literal or length symbol. */
function sym(out: Bits, s: number) {
  out.write(SYM_CODE[s]!, SYM_BITS[s]!)
}

/** A zlib stream of data: one fixed-Huffman block, runs coded as distance-1 matches. */
export function zlibRle(data: Uint8Array): Uint8Array {
  const out = new Bits((data.length >> 2) + 64)
  out.write(0x78, 8)
  out.write(0x01, 8)
  // BFINAL = 1, BTYPE = 01 (fixed Huffman).
  out.write(1, 1)
  out.write(1, 2)
  let i = 0
  while (i < data.length) {
    if (i > 0) {
      const b = data[i - 1]!
      let len = 0
      while (len < 258 && i + len < data.length && data[i + len] === b) len++
      if (len >= 3) {
        sym(out, LEN_CODE[len]!)
        if (LEN_XBITS[len]! > 0) out.write(LEN_XVAL[len]!, LEN_XBITS[len]!)
        // Distance 1: code 0, five bits, no extra bits.
        out.write(0, 5)
        i += len
        continue
      }
    }
    sym(out, data[i]!)
    i++
  }
  sym(out, 256)
  out.flush()
  let a = 1
  let b = 0
  // Take the modulus once per 5552 bytes, the most that cannot overflow 32 bits (as zlib does).
  for (let k = 0; k < data.length; ) {
    const end = Math.min(data.length, k + 5552)
    for (; k < end; k++) {
      a += data[k]!
      b += a
    }
    a %= 65521
    b %= 65521
  }
  const adler = ((b << 16) | a) >>> 0
  const z = out.buf.subarray(0, out.n)
  const res = new Uint8Array(z.length + 4)
  res.set(z)
  res[z.length] = adler >>> 24
  res[z.length + 1] = (adler >>> 16) & 0xff
  res[z.length + 2] = (adler >>> 8) & 0xff
  res[z.length + 3] = adler & 0xff
  return res
}

/** A whole PNG file of an RGB image, 3 bytes a pixel, rows top to bottom. */
export function encodePng(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 3
  // Each row: filter type 1 (Sub), then each byte less the byte 3 to its left.
  const raw = new Uint8Array(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1)
    const s = y * stride
    raw[o] = 1
    raw[o + 1] = rgb[s]!
    raw[o + 2] = rgb[s + 1]!
    raw[o + 3] = rgb[s + 2]!
    for (let x = 3; x < stride; x++) raw[o + 1 + x] = (rgb[s + x]! - rgb[s + x - 3]!) & 0xff
  }
  const idat = zlibRle(raw)
  const chunks: Array<[string, Uint8Array]> = [
    ['IHDR', ihdr(width, height)],
    ['IDAT', idat],
    ['IEND', new Uint8Array(0)],
  ]
  let size = 8
  for (const [, d] of chunks) size += 12 + d.length
  const png = new Uint8Array(size)
  png.set([137, 80, 78, 71, 13, 10, 26, 10])
  let p = 8
  for (const [type, d] of chunks) {
    const v = new DataView(png.buffer, p)
    v.setUint32(0, d.length)
    for (let k = 0; k < 4; k++) png[p + 4 + k] = type.charCodeAt(k)
    png.set(d, p + 8)
    v.setUint32(8 + d.length, crc32(png, p + 4, p + 8 + d.length))
    p += 12 + d.length
  }
  return png
}

function ihdr(width: number, height: number): Uint8Array {
  const d = new Uint8Array(13)
  const v = new DataView(d.buffer)
  v.setUint32(0, width)
  v.setUint32(4, height)
  d[8] = 8 // bit depth
  d[9] = 2 // color type: RGB
  return d
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Standard padded base64. Uses the native Uint8Array.prototype.toBase64 when the runtime has it, then btoa, then base64Loop. */
export function toBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64
  if (typeof native === 'function') return native.call(bytes)
  const b64 = (globalThis as { btoa?: (s: string) => string }).btoa
  if (typeof b64 === 'function') {
    // btoa takes a binary string; build it in chunks so no call gets too many arguments.
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return b64(bin)
  }
  return base64Loop(bytes)
}

/** Standard padded base64 in plain code, for a runtime with neither toBase64 nor btoa. */
export function base64Loop(bytes: Uint8Array): string {
  const parts: string[] = []
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < bytes.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < bytes.length ? B64[n & 63]! : '=')
    if (out.length >= 8192) {
      parts.push(out)
      out = ''
    }
  }
  parts.push(out)
  return parts.join('')
}
