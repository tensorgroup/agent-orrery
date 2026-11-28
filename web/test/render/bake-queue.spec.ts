import { describe, expect, it } from 'vitest'
import { createBakeQueue } from '../../src/render/bake-queue'

describe('createBakeQueue', () => {
  it('runs at most one job per tick, first in first out', () => {
    const q = createBakeQueue()
    const ran: string[] = []
    q.request('a', () => ran.push('a'))
    q.request('b', () => ran.push('b'))
    q.request('c', () => ran.push('c'))
    q.tick()
    expect(ran).toEqual(['a'])
    q.tick()
    q.tick()
    expect(ran).toEqual(['a', 'b', 'c'])
    q.tick()
    expect(ran).toEqual(['a', 'b', 'c'])
  })

  it('keeps one job per key, and a cancelled job does not run', () => {
    const q = createBakeQueue()
    const ran: string[] = []
    q.request('a', () => ran.push('a1'))
    q.request('a', () => ran.push('a2'))
    q.request('b', () => ran.push('b'))
    expect(q.pending('a')).toBe(true)
    q.cancel('a')
    expect(q.pending('a')).toBe(false)
    q.tick()
    q.tick()
    expect(ran).toEqual(['b'])
  })
})
