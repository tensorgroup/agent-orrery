import { describe, expect, it } from 'vitest'
import { fmtAge, fmtEffort, fmtPct, fmtTokens, modelLabel, modelText } from '../../../plugin/sim/format'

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
  it('modelLabel finds the family and version inside a longer id', () => {
    expect(modelLabel('claude-opus-5-5[1m]')).toBe('Opus 5.5')
    expect(modelLabel('us.anthropic.claude-opus-5-5-v1:0')).toBe('Opus 5.5')
    expect(modelLabel('claude-haiku-5-5-20261001')).toBe('Haiku 5.5')
    expect(modelLabel('claude-sonnet-4-20250514')).toBe('Sonnet 4')
    expect(modelLabel('claude-fable-5-2')).toBe('Fable 5.2')
  })
  it('modelText gives the short name and the full id', () => {
    expect(modelText('claude-opus-5-5[1m]')).toBe('Opus 5.5 (claude-opus-5-5[1m])')
    expect(modelText('claude-opus-5-5')).toBe('Opus 5.5 (claude-opus-5-5)')
    expect(modelText('gpt-something-very-long-id')).toBe('gpt-something-very-long-id')
    expect(modelText(null)).toBe('?')
  })
  it('fmtEffort', () => {
    expect(fmtEffort('high')).toBe('high')
    expect(fmtEffort(8000)).toBe('8000')
    expect(fmtEffort(null)).toBe('—')
  })
})
