import { describe, expect, it } from 'vitest'
import { motionPrefs } from '../../src/ui/motion'

describe('motionPrefs', () => {
  it('keeps full motion when the user does not ask to reduce it', () => {
    expect(motionPrefs(() => ({ matches: false }))).toEqual({ reduced: false, orbitSpeed: 1, flashes: true, cameraFly: true })
  })
  it('slows orbits and stops flashes and camera flights when reduced', () => {
    const asked: string[] = []
    const p = motionPrefs((q) => (asked.push(q), { matches: true }))
    expect(p).toEqual({ reduced: true, orbitSpeed: 0.25, flashes: false, cameraFly: false })
    expect(asked[0]).toContain('prefers-reduced-motion')
  })
})
