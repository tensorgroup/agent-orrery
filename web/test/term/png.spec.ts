import { describe, expect, it } from 'vitest'

import { demoSnapshot } from '../../../plugin/sim/demo'
import { applySnapshot, buildTree, createWorld, stepWorld } from '../../../plugin/sim/system'
import { base64Loop, encodePng, toBase64, zlibRle } from '../../../plugin/term/png'
import { createSceneState, IMAGE_MAX_CELLS, imageScale, renderImage } from '../../../plugin/term/scene'

const T0 = 1_800_000_000_000

// The web tsconfig has no Node types: load zlib by a name the type checker does not resolve.
type Zlib = { inflateSync(b: Uint8Array): Uint8Array; crc32(b: Uint8Array): number }
const ZLIB = 'node:zlib'
const zlib = (await import(/* @vite-ignore */ ZLIB)) as Zlib

/** The reference base64: btoa of the bytes as a binary string. */
const refBase64 = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''))

/** Decode an RGB PNG made by encodePng: check the signature, each chunk CRC and IEND, and undo the Sub filter. */
function decode(png: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let p = 8
  let width = 0
  let height = 0
  let ended = false
  const idat: Uint8Array[] = []
  while (p < png.length) {
    const len = view.getUint32(p)
    const type = String.fromCharCode(...png.subarray(p + 4, p + 8))
    const data = png.subarray(p + 8, p + 8 + len)
    expect(view.getUint32(p + 8 + len)).toBe(zlib.crc32(png.subarray(p + 4, p + 8 + len)))
    if (type === 'IHDR') {
      width = view.getUint32(p + 8)
      height = view.getUint32(p + 12)
      expect([...data.subarray(8)]).toEqual([8, 2, 0, 0, 0])
    }
    if (type === 'IDAT') idat.push(data)
    if (type === 'IEND') ended = true
    p += 12 + len
  }
  expect(ended).toBe(true)
  expect(p).toBe(png.length)
  const all = new Uint8Array(idat.reduce((n, d) => n + d.length, 0))
  let o = 0
  for (const d of idat) {
    all.set(d, o)
    o += d.length
  }
  const raw = zlib.inflateSync(all)
  const stride = width * 3
  const rgb = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    expect(raw[y * (stride + 1)]).toBe(1)
    for (let x = 0; x < stride; x++) {
      const left = x >= 3 ? rgb[y * stride + x - 3]! : 0
      rgb[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + left) & 0xff
    }
  }
  return { width, height, rgb }
}

describe('png', () => {
  it('zlibRle inflates back to its input, runs and noise alike', () => {
    const d = new Uint8Array(70_000)
    for (let i = 0; i < d.length; i++) d[i] = i % 9 === 0 ? (i * 131) & 255 : i < 30_000 ? 0 : 7
    expect([...zlib.inflateSync(zlibRle(d))]).toEqual([...d])
    // Every run length from 1 to 300 after a different byte.
    const runs: number[] = []
    for (let n = 1; n <= 300; n++) runs.push(n & 1, ...new Array<number>(n).fill(2 + (n & 1)))
    const r = Uint8Array.from(runs)
    expect([...zlib.inflateSync(zlibRle(r))]).toEqual([...r])
    expect(zlib.inflateSync(zlibRle(new Uint8Array(0))).length).toBe(0)
  })

  it('encodePng round-trips an image through the zlib decoder, with valid chunk CRCs', () => {
    const w = 37
    const h = 11
    const rgb = new Uint8Array(w * h * 3)
    for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 7919) % 251
    const out = decode(encodePng(rgb, w, h))
    expect(out.width).toBe(w)
    expect(out.height).toBe(h)
    expect([...out.rgb]).toEqual([...rgb])
  })

  it('toBase64 and the plain loop are standard padded base64', () => {
    for (const n of [0, 1, 2, 3, 4, 1000, 70_000]) {
      const b = new Uint8Array(n).map((_, i) => (i * 37) & 255)
      expect(toBase64(b)).toBe(refBase64(b))
      expect(base64Loop(b)).toBe(refBase64(b))
    }
  })
})

describe('renderImage', () => {
  it('a demo frame is S by 2S pixels a cell and its PNG is far smaller than the pixels', () => {
    let w = createWorld()
    for (let s = 0; s <= 30; s++) {
      w = applySnapshot(w, demoSnapshot(1, s * 1000, T0))
      for (let k = 0; k < 12; k++) w = stepWorld(w, 1 / 12)
    }
    const f = renderImage(w, buildTree(w), { columns: 70, rows: 40, t: 30, now: T0 + 30_000, state: createSceneState() })
    const S = imageScale(70, 40)
    expect(f.width).toBe(70 * S)
    expect(f.height).toBe(80 * S)
    const png = encodePng(f.rgb, f.width, f.height)
    expect(decode(png).rgb).toEqual(f.rgb)
    expect(png.length).toBeLessThan(f.rgb.length / 3)
  })

  it('the pixel scale stays inside the host limits at every pane size', () => {
    for (const c of [8, 40, 70, 120, 200, IMAGE_MAX_CELLS]) {
      for (const r of [6, 20, 40, 60, IMAGE_MAX_CELLS]) {
        const S = imageScale(c, r)
        expect(S).toBeGreaterThanOrEqual(2)
        expect(c * S).toBeLessThanOrEqual(2048)
        expect(r * 2 * S).toBeLessThanOrEqual(2048)
      }
    }
  })
})
