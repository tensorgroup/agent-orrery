// The frame loop and the pixel-ratio control. Both are pure enough to test without a GPU.
import { C } from '../../../plugin/sim/constants'
import { R } from './constants'

/**
 * Call step(dt) once per frame. dt is in seconds and is clamped to C.DT_MAX.
 * The function that this returns stops the loop.
 */
export function startLoop(
  step: (dt: number) => void,
  raf: (cb: (ts: number) => void) => unknown = (cb) => requestAnimationFrame(cb),
  now: () => number = () => performance.now(),
): () => void {
  let running = true
  let last = now()
  const tick = (): void => {
    if (!running) return
    const t = now()
    const dt = Math.min(Math.max((t - last) / 1000, 0), C.DT_MAX)
    last = t
    step(dt)
    if (running) raf(tick)
  }
  raf(tick)
  return () => {
    running = false
  }
}

export type PixelState = { ratio: number; frames: number[]; stableSince: number }

function median(xs: number[]): number {
  const s = [...xs].sort((p, q) => p - q)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

/**
 * Change the pixel ratio from frame times. A slow window (median over R.SLOW_MS)
 * lowers the ratio by R.RATIO_STEP, to 1 at least. Fast windows (median under
 * R.FAST_MS) for R.RAISE_AFTER_MS raise it, to max at most. A change clears the
 * window. So a raise that makes frames slow goes back after one window.
 */
export function adaptPixelRatio(state: PixelState, frameMs: number, nowMs: number, max: number): PixelState {
  const top = Math.max(1, max)
  const frames = [...state.frames, frameMs].slice(-R.FRAME_WINDOW)
  const ratio = Math.min(top, Math.max(1, state.ratio))
  if (frames.length < R.FRAME_WINDOW) return { ratio, frames, stableSince: state.stableSince }
  const m = median(frames)
  if (m > R.SLOW_MS) {
    if (ratio > 1) return { ratio: Math.max(1, ratio - R.RATIO_STEP), frames: [], stableSince: nowMs }
    return { ratio, frames, stableSince: nowMs }
  }
  if (m < R.FAST_MS) {
    if (ratio < top && nowMs - state.stableSince >= R.RAISE_AFTER_MS)
      return { ratio: Math.min(top, ratio + R.RATIO_STEP), frames: [], stableSince: nowMs }
    return { ratio, frames, stableSince: state.stableSince }
  }
  return { ratio, frames, stableSince: nowMs }
}
