// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderKey } from '../../src/ui/key'

describe('renderKey', () => {
  const line = 'Nested agents are off, so no moons appear.'
  it('shows the depth line only for depthLimit 1', () => {
    const el = document.createElement('div')
    renderKey(el, 1)
    expect(el.textContent).toContain(line)
    for (const d of [null, 2, 3]) {
      renderKey(el, d)
      expect(el.textContent).not.toContain(line)
    }
  })
  it('puts the depth line first, before the legend', () => {
    const el = document.createElement('div')
    renderKey(el, 1)
    const details = el.querySelector('details')!
    expect(details.children[0]!.tagName).toBe('SUMMARY')
    expect(details.children[1]!.textContent).toBe(line)
  })
  it('explains the surface types, the gauge ring and the ticks', () => {
    const el = document.createElement('div')
    renderKey(el, null)
    const t = el.textContent ?? ''
    for (const w of ['Ice world', 'Ocean world', 'Gas giant', 'Crystal world', 'Rocky world', 'ring', 'tick']) {
      expect(t.toLowerCase()).toContain(w.toLowerCase())
    }
  })
  it('says what no ticks mean', () => {
    const el = document.createElement('div')
    renderKey(el, null)
    expect(el.textContent).toContain('No ticks: the effort is not known.')
  })
})
