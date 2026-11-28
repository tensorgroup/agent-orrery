import { describe, expect, it } from 'vitest'
import { fmtAge, fmtEffort, fmtPct, fmtTokens, modelLabel } from '../../src/ui/format'

describe('format', () => {
  it('fmtAge', () => {
    expect(fmtAge(45_000)).toBe('45s')
    expect(fmtAge(12 * 60_000)).toBe('12m')
    expect(fmtAge(2 * 3_600_000 + 5 * 60_000)).toBe('2h05m')
    expect(fmtAge(-5)).toBe('0s')
  })
  it('fmtTokens', () => {
    expect(fmtTokens(999)).toBe('999')
    expect(fmtTokens(12_300)).toBe('12.3k')
    expect(fmtTokens(1_200_000)).toBe('1.2M')
    expect(fmtTokens(null)).toBe('—')
  })
  it('fmtPct', () => {
    expect(fmtPct(50, 200)).toBe('25%')
    expect(fmtPct(null, 200)).toBe('—')
    expect(fmtPct(50, null)).toBe('—')
    expect(fmtPct(50, 0)).toBe('—')
  })
  it('modelLabel', () => {
    expect(modelLabel('claude-sonnet-5-5')).toBe('Sonnet 5.5')
    expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelLabel('gpt-something-very-long-id')).toBe('gpt-something-ve')
    expect(modelLabel('local')).toBe('local')
    expect(modelLabel(null)).toBe('?')
  })
  it('fmtEffort', () => {
    expect(fmtEffort('high')).toBe('high')
    expect(fmtEffort(8000)).toBe('8000')
    expect(fmtEffort(null)).toBe('—')
  })
})
