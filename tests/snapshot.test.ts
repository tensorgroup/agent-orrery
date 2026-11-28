import { expect, test } from 'claude-code/testing'

import { buildSnapshot, emptyTracker, mapStatus, oneLine, sameContent } from '../hooks/snapshot'
import type { EngineAgent, MainInput } from '../hooks/snapshot'

const main: MainInput = { model: 'claude-opus-5-5', effort: 'medium', tokens: 1000, window: 200000, startedAt: 500, costUsd: 1.25 }

const agent = (id: string, over: Partial<EngineAgent> = {}): EngineAgent => ({
  id, description: 'desc ' + id, type: 'general-purpose', label: 'working', tokenCount: 10, startTime: 1000, status: 'running', ...over,
})

const build = (agents: EngineAgent[], tracker = emptyTracker(), now = 5000, m = main) => buildSnapshot(m, agents, 2, tracker, now)

test('maps every engine status', () => {
  const pairs = [
    ['pending', 'forming'], ['running', 'running'], ['waiting', 'waiting'], ['idle', 'idle'],
    ['completed', 'done'], ['failed', 'failed'], ['killed', 'stopped'],
  ] as const
  for (const [engine, out] of pairs) {
    const a = agent('a', { status: engine })
    expect(mapStatus(a, [a])).toBe(out)
  }
})

test('waiting with a running grandchild is waiting-children', () => {
  const a = agent('a', { status: 'waiting' })
  const b = agent('b', { parentId: 'a', status: 'waiting' })
  const c = agent('c', { parentId: 'b', status: 'running' })
  expect(mapStatus(a, [a, b, c])).toBe('waiting-children')
  expect(mapStatus(a, [a, b, { ...c, status: 'idle' }])).toBe('waiting')
})

test('builds the main row', () => {
  const { snapshot } = build([])
  expect(snapshot.v).toBe(1)
  expect(snapshot.t).toBe(5000)
  expect(snapshot.session).toEqual({ startedAt: 500, costUsd: 1.25, depthLimit: 2 })
  expect(snapshot.agents).toEqual([
    { id: 'main', parentId: null, name: 'main', label: '', model: 'claude-opus-5-5', effort: 'medium', tokens: 1000, window: 200000, start: 500, endedAt: null, status: 'running' },
  ])
  expect(build([], emptyTracker(), 7000, { ...main, startedAt: 0 }).snapshot.agents[0]?.start).toBe(7000)
})

test('top-level agents get parentId main', () => {
  const { snapshot } = build([agent('a')])
  expect(snapshot.agents.find(r => r.id === 'a')?.parentId).toBe('main')
})

test('an orphan attaches to its nearest ancestor after its parent left the list', () => {
  const first = build([agent('a'), agent('b', { parentId: 'a' }), agent('c', { parentId: 'b' })])
  const second = build([agent('a'), agent('c', { parentId: 'b' })], first.tracker, 6000)
  expect(second.snapshot.agents.find(r => r.id === 'c')?.parentId).toBe('a')
})

test('an orphan with no known ancestor attaches to main', () => {
  const { snapshot } = build([agent('c', { parentId: 'ghost' })])
  expect(snapshot.agents.find(r => r.id === 'c')?.parentId).toBe('main')
})

test('name falls back over empty strings', () => {
  const rows = build([
    agent('a', { name: '', description: '  from desc  ' }),
    agent('b', { name: ' ', description: '', type: 'explore' }),
    agent('c', { name: 'x'.repeat(60) }),
  ]).snapshot.agents
  expect(rows.find(r => r.id === 'a')?.name).toBe('from desc')
  expect(rows.find(r => r.id === 'b')?.name).toBe('explore')
  expect(rows.find(r => r.id === 'c')?.name).toBe('x'.repeat(40))
})

test('label is one line', () => {
  expect(oneLine('a\n  b\t\tc', 80)).toBe('a b c')
  expect(oneLine('x'.repeat(100), 80)).toBe('x'.repeat(79) + '…')
  expect(oneLine('x'.repeat(80), 80)).toBe('x'.repeat(80))
  const row = build([agent('a', { label: 'line one\nline two' })]).snapshot.agents[1]
  expect(row?.label).toBe('line one line two')
})

test('effort and model fall back to lastRequest', () => {
  const rows = build([
    agent('a', { lastRequest: { model: 'claude-sonnet-5-5', effort: 'high' } }),
    agent('b', { model: 'm1', effort: 3, lastRequest: { model: 'm2', effort: 'low' } }),
    agent('c', { effort: 0 }),
  ]).snapshot.agents
  expect(rows.find(r => r.id === 'a')).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high' })
  expect(rows.find(r => r.id === 'b')).toMatchObject({ model: 'm1', effort: 3 })
  expect(rows.find(r => r.id === 'c')?.effort).toBe(0)
})

test('absent window and model are null', () => {
  const row = build([agent('a')]).snapshot.agents[1]
  expect(row).toMatchObject({ model: null, effort: null, window: null, tokens: 10 })
})

test('sets endedAt at the first ended status and keeps it', () => {
  const t1 = build([agent('a', { status: 'completed' })], emptyTracker(), 5000)
  expect(t1.snapshot.agents[1]?.endedAt).toBe(5000)
  const t2 = build([agent('a', { status: 'completed' })], t1.tracker, 8000)
  expect(t2.snapshot.agents[1]?.endedAt).toBe(5000)
})

test('keeps an ended row 10 s after the engine drops it, then drops it', () => {
  const t1 = build([agent('a', { status: 'failed' })], emptyTracker(), 5000)
  const t2 = build([], t1.tracker, 14999)
  expect(t2.snapshot.agents.map(r => r.id)).toEqual(['main', 'a'])
  expect(t2.snapshot.agents[1]).toMatchObject({ status: 'failed', endedAt: 5000 })
  const t3 = build([], t2.tracker, 15000)
  expect(t3.snapshot.agents.map(r => r.id)).toEqual(['main'])
  expect(Object.keys(t3.tracker.lastRows)).toEqual([])
  expect(Object.keys(t3.tracker.endedAt)).toEqual([])
})

test('drops at once an agent that the engine drops with no ended status', () => {
  const t1 = build([agent('a')], emptyTracker(), 5000)
  expect(build([], t1.tracker, 5100).snapshot.agents.map(r => r.id)).toEqual(['main'])
})

test('clears endedAt when an ended agent runs again', () => {
  const t1 = build([agent('a', { status: 'completed' })], emptyTracker(), 5000)
  const t2 = build([agent('a', { status: 'running' })], t1.tracker, 6000)
  expect(t2.snapshot.agents[1]).toMatchObject({ status: 'running', endedAt: null })
  expect(t2.tracker.endedAt).toEqual({})
})

test('holds the last main tokens when tokens are absent', () => {
  const t1 = build([])
  const t2 = build([], t1.tracker, 6000, { ...main, tokens: null })
  expect(t2.snapshot.agents[0]?.tokens).toBe(1000)
  expect(build([], emptyTracker(), 6000, { ...main, tokens: null }).snapshot.agents[0]?.tokens).toBe(null)
})

test('sameContent ignores t', () => {
  const a = build([agent('a')]).snapshot
  expect(sameContent(null, a)).toBe(false)
  expect(sameContent(a, { ...a, t: a.t + 1000 })).toBe(true)
  expect(sameContent(a, build([agent('a', { tokenCount: 11 })]).snapshot)).toBe(false)
})

test('depthLimit and costUsd pass through', () => {
  const { snapshot } = buildSnapshot({ ...main, costUsd: null }, [], null, emptyTracker(), 5000)
  expect(snapshot.session.depthLimit).toBe(null)
  expect(snapshot.session.costUsd).toBe(null)
  expect(build([]).snapshot.session).toMatchObject({ costUsd: 1.25, depthLimit: 2 })
})

test('does not mutate the input tracker, and caps parentOf at 500 oldest first', () => {
  const t0 = emptyTracker()
  const many = Array.from({ length: 510 }, (_, i) => agent('agent-' + i))
  const t1 = build(many, t0)
  expect(Object.keys(t0.parentOf)).toEqual([])
  expect(Object.keys(t1.tracker.parentOf).length).toBe(500)
  expect(t1.tracker.parentOf['agent-0']).toBe(undefined)
  expect(t1.tracker.parentOf['agent-509']).toBe(null)
})

test('a kept child whose parent was dropped with no ended status attaches to its nearest listed ancestor', () => {
  const t1 = build([agent('g'), agent('p', { parentId: 'g' }), agent('c', { parentId: 'p', status: 'completed' })], emptyTracker(), 5000)
  const t2 = build([agent('g')], t1.tracker, 6000)
  expect(t2.snapshot.agents.map(r => r.id)).toEqual(['main', 'g', 'c'])
  expect(t2.snapshot.agents.find(r => r.id === 'c')?.parentId).toBe('g')
  const t3 = build([], t1.tracker, 6000)
  expect(t3.snapshot.agents.find(r => r.id === 'c')?.parentId).toBe('main')
})

test('a kept child whose kept parent expired first attaches past it', () => {
  const t1 = build([agent('p', { status: 'completed' }), agent('c', { parentId: 'p', status: 'running' })], emptyTracker(), 5000)
  const t2 = build([agent('c', { parentId: 'p', status: 'completed' })], t1.tracker, 9000)
  const t3 = build([], t2.tracker, 15000)
  expect(t3.snapshot.agents.map(r => r.id)).toEqual(['main', 'c'])
  expect(t3.snapshot.agents[1]?.parentId).toBe('main')
})

test('an unknown engine status maps to idle', () => {
  const a = { ...agent('a'), status: 'bogus' } as unknown as EngineAgent
  expect(mapStatus(a, [a])).toBe('idle')
  expect(build([a]).snapshot.agents[1]?.status).toBe('idle')
})

test('drops a listed ended row 10 s after endedAt and keeps its endedAt while it is listed', () => {
  const t1 = build([agent('a', { status: 'completed' })], emptyTracker(), 5000)
  const t2 = build([agent('a', { status: 'completed' })], t1.tracker, 14999)
  expect(t2.snapshot.agents.map(r => r.id)).toEqual(['main', 'a'])
  const t3 = build([agent('a', { status: 'completed' })], t2.tracker, 15000)
  expect(t3.snapshot.agents.map(r => r.id)).toEqual(['main'])
  expect(t3.tracker.endedAt).toEqual({ a: 5000 })
  // Still listed later: still dropped, and endedAt does not move.
  const t4 = build([agent('a', { status: 'completed' })], t3.tracker, 30000)
  expect(t4.snapshot.agents.map(r => r.id)).toEqual(['main'])
  expect(t4.tracker.endedAt).toEqual({ a: 5000 })
  // The agent runs again: it comes back, and endedAt is cleared.
  const t5 = build([agent('a', { status: 'running' })], t4.tracker, 31000)
  expect(t5.snapshot.agents[1]).toMatchObject({ id: 'a', status: 'running', endedAt: null })
  expect(t5.tracker.endedAt).toEqual({})
  // It ends again: a new endedAt.
  const t6 = build([agent('a', { status: 'failed' })], t5.tracker, 32000)
  expect(t6.snapshot.agents[1]).toMatchObject({ id: 'a', status: 'failed', endedAt: 32000 })
})

test('a child of a dropped listed ended row attaches to its nearest shown ancestor', () => {
  const t1 = build([agent('p', { status: 'completed' }), agent('c', { parentId: 'p' })], emptyTracker(), 5000)
  const t2 = build([agent('p', { status: 'completed' }), agent('c', { parentId: 'p' })], t1.tracker, 15000)
  expect(t2.snapshot.agents.map(r => r.id)).toEqual(['main', 'c'])
  expect(t2.snapshot.agents[1]?.parentId).toBe('main')
})

test('waiting with a running grandchild re-attached through parentOf is waiting-children', () => {
  const t1 = build([agent('a', { status: 'waiting' }), agent('x', { parentId: 'a', status: 'waiting' }), agent('c', { parentId: 'x' })], emptyTracker(), 5000)
  // x leaves the list. c re-attaches to a, and a is waiting for it.
  const t2 = build([agent('a', { status: 'waiting' }), agent('c', { parentId: 'x' })], t1.tracker, 6000)
  expect(t2.snapshot.agents.find(r => r.id === 'c')?.parentId).toBe('a')
  expect(t2.snapshot.agents.find(r => r.id === 'a')?.status).toBe('waiting-children')
})
