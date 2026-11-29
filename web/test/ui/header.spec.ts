// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { emptySession, type Snapshot } from '../../../plugin/contract/snapshot'
import { renderHeader } from '../../src/ui/header'

describe('renderHeader', () => {
  it('shows model, effort, fill, time, cost and state', () => {
    const el = document.createElement('header')
    const s: Snapshot = {
      ...emptySession(0),
      session: { startedAt: 0, costUsd: 1.234, depthLimit: 2 },
      agents: [
        { id: 'main', parentId: null, name: 'main', label: '', model: 'claude-opus-5-5', effort: 'medium', tokens: 50_000, window: 200_000, start: 0, endedAt: null, status: 'running' },
      ],
    }
    renderHeader(el, s, 'live', 5 * 60_000)
    const t = el.textContent ?? ''
    for (const part of ['Opus 5.5', 'medium', '25%', '5m', '≈ $1.23', 'live']) expect(t).toContain(part)
  })
  it('handles an empty session without a cost', () => {
    const el = document.createElement('header')
    renderHeader(el, emptySession(0), 'new-session', 0)
    expect(el.textContent).toContain('?')
    expect(el.textContent).toContain('—')
  })
})
