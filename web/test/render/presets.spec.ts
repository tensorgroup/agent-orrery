import { describe, expect, it } from 'vitest'
import { MOON_PRESETS, WEATHER, effortLevel, familyOf, octavesFor, type Family } from '../../src/render/presets'

describe('familyOf', () => {
  it('maps model ids to families by substring', () => {
    expect(familyOf('claude-haiku-4-5')).toBe('haiku')
    expect(familyOf('claude-sonnet-5-5')).toBe('sonnet')
    expect(familyOf('claude-opus-5-5')).toBe('opus')
    expect(familyOf('claude-fable-5-2')).toBe('fable')
    expect(familyOf('gpt-6')).toBe('other')
    expect(familyOf(null)).toBe('other')
  })
})

describe('effortLevel', () => {
  it('maps each named level, and a number or null to 0', () => {
    expect(effortLevel('low')).toBe(1)
    expect(effortLevel('medium')).toBe(2)
    expect(effortLevel('high')).toBe(3)
    expect(effortLevel('xhigh')).toBe(4)
    expect(effortLevel('max')).toBe(5)
    expect(effortLevel(7)).toBe(0)
    expect(effortLevel(null)).toBe(0)
  })
})

describe('WEATHER', () => {
  it('WEATHER coverage rises from level 1 to 5', () => {
    for (let l = 1; l < 5; l++) {
      const a = WEATHER[l as 1 | 2 | 3 | 4]
      const b = WEATHER[(l + 1) as 2 | 3 | 4 | 5]
      expect(b.coverage).toBeGreaterThan(a.coverage)
    }
  })

  it('level 0 has the medium clouds of level 2', () => {
    expect(WEATHER[0]).toEqual(WEATHER[2])
  })

  it('adds cyclones at 3, lightning at 4 and auroras at 5', () => {
    expect(WEATHER[2].cyclones).toBe(0)
    expect(WEATHER[3].cyclones).toBeGreaterThan(0)
    expect(WEATHER[3].lightning).toBe(false)
    expect(WEATHER[4].lightning).toBe(true)
    expect(WEATHER[4].aurora).toBe(false)
    expect(WEATHER[5].lightning).toBe(true)
    expect(WEATHER[5].aurora).toBe(true)
  })
})

describe('octavesFor', () => {
  it('gives 2 under 8 px, 4 under 64 px, else 6', () => {
    expect(octavesFor(0)).toBe(2)
    expect(octavesFor(7.9)).toBe(2)
    expect(octavesFor(8)).toBe(4)
    expect(octavesFor(63.9)).toBe(4)
    expect(octavesFor(64)).toBe(6)
    expect(octavesFor(2000)).toBe(6)
  })
})

describe('MOON_PRESETS', () => {
  it('MOON_PRESETS has a distinct terrain for every family', () => {
    const want: Record<Family, string> = {
      haiku: 'ice', sonnet: 'regolith', opus: 'basalt', fable: 'glassy', other: 'rust',
    }
    const fams = Object.keys(want) as Family[]
    expect(Object.keys(MOON_PRESETS).sort()).toEqual([...fams].sort())
    for (const f of fams) expect(MOON_PRESETS[f].terrain).toBe(want[f])
    // The look differs too, not only the name: no two families share a ground color.
    const grounds = new Set(fams.map((f) => MOON_PRESETS[f].colA.join(',')))
    expect(grounds.size).toBe(fams.length)
    for (const f of fams) {
      const p = MOON_PRESETS[f]
      for (const c of [...p.colA, ...p.colB, ...p.colC]) {
        expect(c).toBeGreaterThanOrEqual(0)
        expect(c).toBeLessThan(1)
      }
      expect(p.relief).toBeGreaterThan(0)
    }
  })
})
