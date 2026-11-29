import { expect, test } from 'claude-code/testing'

import type { Snapshot } from '../contract/snapshot'
import { createLoadFixture, demoSnapshot } from '../sim/demo'
import { applySnapshot, buildTree, createWorld, stepWorld, type World } from '../sim/system'
import { agentLines, columnHeaderLine, headerLine } from '../term/list'
import { createSceneState, encodeCells, renderScene, type Frame, type PixelMode } from '../term/scene'

const T0 = 1_800_000_000_000

/** Play the demo up to a second, 12 steps a second, and draw the last frame. */
function demoFrame(sec: number, columns: number, rows: number, pixels: PixelMode = 'quadrant'): Frame {
  let w: World = createWorld()
  const state = createSceneState()
  for (let s = 0; s <= sec; s++) {
    w = applySnapshot(w, demoSnapshot(1, s * 1000, T0))
    for (let k = 0; k < 12; k++) w = stepWorld(w, 1 / 12)
  }
  return renderScene(w, buildTree(w), { columns, rows, t: sec, now: T0 + sec * 1000, state, pixels })
}

function pairs(f: Frame): number {
  const set = new Set<string>()
  for (let i = 0; i < f.words.length; i += 3) set.add(`${f.words[i + 1]}:${f.words[i + 2]}`)
  return set.size
}

test('demo frames stay under the 1024 color pairs that a Raster paints exactly', () => {
  for (const pixels of ['quadrant', 'half'] as const) {
    for (const sec of [10, 60, 120, 200, 280]) {
      expect(pairs(demoFrame(sec, 120, 40, pixels))).toBeLessThan(1024)
      expect(pairs(demoFrame(sec, 60, 30, pixels))).toBeLessThan(1024)
    }
  }
})

test('a 40-body load fixture stays under 1024 color pairs, also in a wide pane', () => {
  let w = applySnapshot(createWorld(), createLoadFixture(40, T0))
  for (let k = 0; k < 60; k++) w = stepWorld(w, 1 / 12)
  for (const pixels of ['quadrant', 'half'] as const) {
    for (const [columns, rows] of [[140, 50], [260, 60]] as const) {
      const f = renderScene(w, buildTree(w), { columns, rows, t: 5, now: T0 + 5000, state: createSceneState(), pixels })
      expect(pairs(f)).toBeLessThan(1024)
    }
  }
})

test('a frame drawn with a reused sample buffer matches a fresh one', () => {
  let w = applySnapshot(createWorld(), demoSnapshot(1, 60_000, T0))
  for (let k = 0; k < 24; k++) w = stepWorld(w, 1 / 12)
  const kept = createSceneState()
  renderScene(w, buildTree(w), { columns: 80, rows: 24, t: 1, now: T0 + 60_000, state: kept })
  // A fresh state with the same zoom and stars, but no sample buffer.
  const fresh = { ...createSceneState(), scale: kept.scale, stars: kept.stars }
  const again = renderScene(w, buildTree(w), { columns: 80, rows: 24, t: 2, now: T0 + 60_000, state: kept })
  const first = renderScene(w, buildTree(w), { columns: 80, rows: 24, t: 2, now: T0 + 60_000, state: fresh })
  expect(Array.from(again.words)).toEqual(Array.from(first.words))
})

/** The blocks a frame may use: half blocks, left and right halves, and the quadrants. All BMP. */
const BLOCKS = new Set([0x2580, 0x2584, 0x258c, 0x2590, ...Array.from({ length: 10 }, (_, i) => 0x2596 + i)])

test('every cell holds a width-1 BMP character: a block, space, printable ASCII or a dot', () => {
  const s: Snapshot = demoSnapshot(1, 60_000, T0)
  s.agents[1] = { ...s.agents[1]!, name: 'scout 🚀 日本' }
  let w = applySnapshot(createWorld(), s)
  for (let k = 0; k < 24; k++) w = stepWorld(w, 1 / 12)
  for (const pixels of ['quadrant', 'half'] as const) {
    const f = renderScene(w, buildTree(w), { columns: 100, rows: 34, t: 2, now: s.t, state: createSceneState(), pixels })
    for (let i = 0; i < f.words.length; i += 3) {
      const cp = f.words[i]!
      expect(cp).toBeLessThanOrEqual(0xffff)
      expect(BLOCKS.has(cp) || cp === 0xb7 || (cp >= 0x20 && cp < 0x7f)).toBe(true)
      if (pixels === 'half') expect(cp === 0x2580 || cp === 0x2584 || cp === 0xb7 || (cp >= 0x20 && cp < 0x7f)).toBe(true)
    }
  }
})

test('quadrant mode uses quadrant blocks', () => {
  const f = demoFrame(60, 120, 40)
  let quads = 0
  for (let i = 0; i < f.words.length; i += 3) if (f.words[i]! >= 0x2596 && f.words[i]! <= 0x259f) quads++
  expect(quads).toBeGreaterThan(0)
})

test('the cells encode as padded base64 of little-endian u32 triplets', () => {
  const words = Uint32Array.of(0x2580, 0xff8800, 0x01000000)
  const b64 = encodeCells(words)
  expect(b64.length).toBe(16)
  expect(b64).toBe('gCUAAACI/wAAAAAB')
})

test('an empty world draws a frame of the asked size', () => {
  const f = renderScene(createWorld(), buildTree(createWorld()), { columns: 20, rows: 6, t: 0, now: T0, state: createSceneState() })
  expect(f.words.length).toBe(20 * 6 * 3)
})

test('each agent line fits the width it was made for', () => {
  const s = demoSnapshot(1, 120_000, T0)
  for (const width of [34, 46, 60, 80, 110]) {
    for (const line of agentLines(s, s.t, width)) {
      expect(line.map((x) => x.t).join('').length).toBeLessThanOrEqual(width)
    }
  }
  expect(headerLine(s, s.t, 'demo').map((x) => x.t).join('')).toContain('demo')
})

test('the column names line up with the agent lines at each depth', () => {
  const s = demoSnapshot(1, 120_000, T0)
  const text = (l: ReturnType<typeof columnHeaderLine>) => l.map((x) => x.t).join('')
  for (const width of [50, 72, 110]) {
    const head = text(columnHeaderLine(width))
    expect(head.length).toBeLessThanOrEqual(width)
    const at = head.indexOf('MODEL')
    const rows = agentLines(s, s.t, width).map(text)
    // Rows at depth 0, 1 and 2 all start the model text under the word MODEL.
    for (const r of rows) {
      expect(r[at - 1]).toBe(' ')
      expect(r[at]).not.toBe(' ')
    }
  }
})
