import { describe, expect, it } from 'vitest'
import { adaptPixelRatio, startLoop } from '../../src/render/loop'

/** A fake frame scheduler. run() calls the queued frame once. */
function fakeRaf() {
  let next: ((ts: number) => void) | null = null
  return {
    raf: (cb: (ts: number) => void) => {
      next = cb
    },
    run() {
      const cb = next
      next = null
      cb?.(0)
    },
  }
}

describe('startLoop', () => {
  it('loop clamps dt to 0.1 s', () => {
    const f = fakeRaf()
    let t = 1000
    const dts: number[] = []
    const stop = startLoop((dt) => dts.push(dt), f.raf, () => t)
    t += 16
    f.run()
    t += 500
    f.run()
    stop()
    expect(dts[0]).toBeCloseTo(0.016, 6)
    expect(dts[1]).toBe(0.1)
  })

  it('stops after the stop function is called', () => {
    const f = fakeRaf()
    let t = 0
    const dts: number[] = []
    const stop = startLoop((dt) => dts.push(dt), f.raf, () => t)
    t += 10
    f.run()
    stop()
    t += 10
    f.run()
    expect(dts).toHaveLength(1)
  })

  it('loop works with the default clock', () => {
    const f = fakeRaf()
    const dts: number[] = []
    expect(() => {
      const stop = startLoop((dt) => dts.push(dt), f.raf)
      f.run()
      f.run()
      stop()
    }).not.toThrow()
    expect(dts).toHaveLength(2)
    for (const dt of dts) {
      expect(dt).toBeGreaterThanOrEqual(0)
      expect(dt).toBeLessThanOrEqual(0.1)
    }
  })
})

type PixelState = { ratio: number; frames: number[]; stableSince: number }

/** Feed n frames of the same length, 1 frame each frameMs. */
function feed(s: PixelState, n: number, frameMs: number, startMs: number, max: number): [PixelState, number] {
  let now = startMs
  for (let i = 0; i < n; i++) {
    now += frameMs
    s = adaptPixelRatio(s, frameMs, now, max)
  }
  return [s, now]
}

describe('adaptPixelRatio', () => {
  it('adaptPixelRatio lowers on slow frames', () => {
    const s0: PixelState = { ratio: 2, frames: [], stableSince: 0 }
    const [s59] = feed(s0, 59, 25, 0, 2)
    expect(s59.ratio).toBe(2)
    const [s] = feed(s0, 60, 25, 0, 2)
    expect(s.ratio).toBe(1.75)
    let low = s
    let now = 0
    for (let k = 0; k < 10; k++) [low, now] = feed(low, 60, 25, now, 2)
    expect(low.ratio).toBe(1)
  })

  it('adaptPixelRatio raises after 5 s of fast frames and stays in bounds', () => {
    const s0: PixelState = { ratio: 1, frames: [], stableSince: 0 }
    // 4.9 s of fast frames: no change.
    const [early] = feed(s0, 490, 10, 0, 1.5)
    expect(early.ratio).toBe(1)
    const [s, now] = feed(s0, 510, 10, 0, 1.5)
    expect(s.ratio).toBe(1.25)
    // More fast frames go up to max and no further.
    const [top] = feed(s, 3000, 10, now, 1.5)
    expect(top.ratio).toBe(1.5)
  })

  it('goes back after a raise that slows frames', () => {
    const s0: PixelState = { ratio: 1, frames: [], stableSince: 0 }
    const [raised, now] = feed(s0, 510, 10, 0, 2)
    expect(raised.ratio).toBe(1.25)
    const [back] = feed(raised, 60, 22, now, 2)
    expect(back.ratio).toBe(1)
  })

  it('raises at 60 Hz: vsync frames of 16.7 ms count as fast', () => {
    const s0: PixelState = { ratio: 1, frames: [], stableSince: 0 }
    const [s] = feed(s0, 320, 16.7, 0, 2)
    expect(s.ratio).toBe(1.25)
  })

  it('keeps the ratio for frames between 17.2 and 20 ms', () => {
    const s0: PixelState = { ratio: 1.5, frames: [], stableSince: 0 }
    for (const ms of [17.5, 18.5, 19.9]) {
      const [s] = feed(s0, 2000, ms, 0, 2)
      expect(s.ratio).toBe(1.5)
    }
  })
})
