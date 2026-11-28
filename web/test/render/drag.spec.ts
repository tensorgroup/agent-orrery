import { describe, expect, it } from 'vitest'
import { createDragTracker } from '../../src/render/drag'

const ev = (x: number, y: number, buttons = 1) => ({ clientX: x, clientY: y, buttons })

describe('createDragTracker', () => {
  it('pointerdown then pointerup is not a move', () => {
    const t = createDragTracker(5)
    t.down(ev(10, 10))
    t.up()
    expect(t.move(ev(30, 30))).toBe(false)
  })

  it('a 4 px move is not a move', () => {
    const t = createDragTracker(5)
    t.down(ev(10, 10))
    expect(t.move(ev(14, 10))).toBe(false)
  })

  it('a 6 px move with a button down is a move', () => {
    const t = createDragTracker(5)
    t.down(ev(10, 10))
    expect(t.move(ev(16, 10))).toBe(true)
  })

  it('a move with no button down is not a move', () => {
    const t = createDragTracker(5)
    t.down(ev(10, 10))
    expect(t.move(ev(30, 10, 0))).toBe(false)
  })

  it('a move with no pointerdown before it is not a move', () => {
    const t = createDragTracker(5)
    expect(t.move(ev(30, 10))).toBe(false)
  })
})
