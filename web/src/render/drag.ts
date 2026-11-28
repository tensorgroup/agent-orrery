// Click versus drag. A pointer move larger than the threshold, with a button down, is a drag.

export type PointerLike = { clientX: number; clientY: number; buttons: number }

export type DragTracker = {
  down(e: PointerLike): void
  /** True when this move makes the gesture a drag. */
  move(e: PointerLike): boolean
  up(): void
}

export function createDragTracker(thresholdPx: number): DragTracker {
  let start: { x: number; y: number } | null = null
  return {
    down(e) {
      start = { x: e.clientX, y: e.clientY }
    },
    move(e) {
      if (!start || e.buttons === 0) return false
      return Math.hypot(e.clientX - start.x, e.clientY - start.y) > thresholdPx
    },
    up() {
      start = null
    },
  }
}
