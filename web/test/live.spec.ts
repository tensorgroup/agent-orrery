import { describe, expect, it, vi } from 'vitest'
import { emptySession, SNAPSHOT_VERSION, type Snapshot } from '../../plugin/contract/snapshot'
import { connectLive, nextState, readPairCode, type ConnState } from '../src/data/live'

function loc(hash: string): Location {
  return { hash, pathname: '/', search: '?demo=1' } as unknown as Location
}
function hist() {
  return { replaceState: vi.fn() } as unknown as History & { replaceState: ReturnType<typeof vi.fn> }
}
function store(initial: Record<string, string> = {}): Storage {
  const m = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  } as unknown as Storage
}

class FakeES {
  static all: FakeES[] = []
  listeners = new Map<string, ((e: any) => void)[]>()
  closed = false
  readyState = 0
  constructor(public url: string) {
    FakeES.all.push(this)
  }
  addEventListener(t: string, f: (e: any) => void) {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), f])
  }
  close() {
    this.closed = true
    this.readyState = 2
  }
  emit(t: string, e: any = {}) {
    for (const f of this.listeners.get(t) ?? []) f(e)
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function snap(t: number): Snapshot {
  return {
    v: SNAPSHOT_VERSION,
    t,
    session: { startedAt: 0, costUsd: null, depthLimit: null },
    agents: [
      { id: 'main', parentId: null, name: 'main', label: '', model: null, effort: null, tokens: 1, window: 2, start: 0, endedAt: null, status: 'running' },
    ],
  }
}

function setup(opts: { hash?: string; stored?: Record<string, string>; fetch?: any } = {}) {
  FakeES.all = []
  const h = hist()
  const storage = store(opts.stored)
  let nowMs = 1000
  let tick: () => void = () => {}
  const timers: Array<{ f: () => void; ms: number }> = []
  const fetchFn =
    opts.fetch ?? vi.fn(async () => new Response(JSON.stringify({ ticket: 'T1.sig' }), { status: 200 }))
  const source = connectLive({
    fetch: fetchFn,
    EventSource: FakeES as unknown as typeof EventSource,
    storage,
    now: () => nowMs,
    loc: loc(opts.hash ?? ''),
    hist: h,
    setInterval: ((f: () => void) => {
      tick = f
      return 1
    }) as unknown as typeof setInterval,
    setTimeout: ((f: () => void, ms: number) => {
      timers.push({ f, ms })
      return timers.length
    }) as unknown as typeof setTimeout,
  })
  const states: ConnState[] = []
  const snaps: Snapshot[] = []
  source.subscribe((s) => snaps.push(s), (s) => states.push(s))
  /** Run the oldest timer. */
  const fire = () => timers.shift()!.f()
  return { fetchFn, storage, states, snaps, h, timers, fire, advance: (ms: number) => { nowMs += ms; tick() } }
}

describe('readPairCode', () => {
  it('reads and removes the fragment', () => {
    const h = hist()
    expect(readPairCode(loc('#pair=abc123'), h)).toBe('abc123')
    expect(h.replaceState).toHaveBeenCalledWith(null, '', '/?demo=1')
  })
  it('returns null without a code and leaves the URL alone', () => {
    const h = hist()
    expect(readPairCode(loc(''), h)).toBeNull()
    expect(h.replaceState).not.toHaveBeenCalled()
  })
})

describe('connectLive', () => {
  it('pairs once, stores the ticket, opens /events with it', async () => {
    const t = setup({ hash: '#pair=code1' })
    expect(FakeES.all).toHaveLength(0)
    await flush()
    expect(t.fetchFn).toHaveBeenCalledTimes(1)
    const [url, init] = t.fetchFn.mock.calls[0]
    expect(url).toBe('/pair')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ code: 'code1' })
    expect(t.storage.getItem('orrery.ticket')).toBe('T1.sig')
    expect(FakeES.all).toHaveLength(1)
    expect(FakeES.all[0]!.url).toBe('/events?t=T1.sig')
  })

  it('a pair code in the URL replaces a stored ticket', async () => {
    const t = setup({ hash: '#pair=new', stored: { 'orrery.ticket': 'OLD' } })
    await flush()
    expect(t.fetchFn).toHaveBeenCalledTimes(1)
    expect(t.storage.getItem('orrery.ticket')).toBe('T1.sig')
    expect(FakeES.all[0]!.url).toBe('/events?t=T1.sig')
  })

  it('reuses a stored ticket without pairing', async () => {
    const t = setup({ stored: { 'orrery.ticket': 'STORED' } })
    await flush()
    expect(t.fetchFn).not.toHaveBeenCalled()
    expect(FakeES.all[0]!.url).toBe('/events?t=STORED')
  })

  it('no code and no ticket is unpaired', async () => {
    const t = setup()
    await flush()
    expect(t.states.at(-1)).toBe('unpaired')
    expect(FakeES.all).toHaveLength(0)
  })

  it('a refused pair code is unpaired', async () => {
    const t = setup({ hash: '#pair=bad', fetch: vi.fn(async () => new Response('', { status: 403 })) })
    await flush()
    expect(t.states.at(-1)).toBe('unpaired')
    expect(FakeES.all).toHaveLength(0)
  })

  it('401 is unpaired and drops the ticket', async () => {
    const fetchFn = vi.fn(async (_u: string) => new Response('', { status: 401 }))
    const t = setup({ stored: { 'orrery.ticket': 'BAD' }, fetch: fetchFn })
    await flush()
    FakeES.all[0]!.emit('error')
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(fetchFn.mock.calls[0]![0]).toBe('/events?t=BAD')
    expect(t.states.at(-1)).toBe('unpaired')
    expect(t.storage.getItem('orrery.ticket')).toBeNull()
    expect(FakeES.all[0]!.closed).toBe(true)
  })

  it('an error before open without a 401 is disconnected', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 200 }))
    const t = setup({ stored: { 'orrery.ticket': 'OK' }, fetch: fetchFn })
    await flush()
    FakeES.all[0]!.emit('error')
    await flush()
    expect(t.states.at(-1)).toBe('disconnected')
    expect(t.storage.getItem('orrery.ticket')).toBe('OK')
  })

  it('goes live on a snapshot, stale after 15 s, new-session on an empty one', async () => {
    const t = setup({ stored: { 'orrery.ticket': 'OK' } })
    await flush()
    const es = FakeES.all[0]!
    es.emit('open')
    es.emit('snapshot', { data: JSON.stringify(snap(1)) })
    expect(t.snaps).toHaveLength(1)
    expect(t.states.at(-1)).toBe('live')
    t.advance(15_001)
    expect(t.states.at(-1)).toBe('stale')
    es.emit('snapshot', { data: JSON.stringify(emptySession(2)) })
    expect(t.states.at(-1)).toBe('new-session')
    es.emit('snapshot', { data: JSON.stringify(snap(3)) })
    expect(t.states.at(-1)).toBe('live')
  })

  it('an error that closes the source after open probes, and a 401 is unpaired', async () => {
    const fetchFn = vi.fn(async (_u: string) => new Response('', { status: 401 }))
    const t = setup({ stored: { 'orrery.ticket': 'OLD' }, fetch: fetchFn })
    await flush()
    const es = FakeES.all[0]!
    es.emit('open')
    es.readyState = 2
    es.emit('error')
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(fetchFn.mock.calls[0]![0]).toBe('/events?t=OLD')
    expect(t.states.at(-1)).toBe('unpaired')
    expect(t.timers).toHaveLength(0)
  })

  it('a closed source with no 401 opens again with backoff', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 200 }))
    const t = setup({ stored: { 'orrery.ticket': 'OK' }, fetch: fetchFn })
    await flush()
    const first = FakeES.all[0]!
    first.emit('open')
    first.readyState = 2
    first.emit('error')
    await flush()
    expect(t.states.at(-1)).toBe('disconnected')
    expect(t.timers.map((x) => x.ms)).toEqual([1000])
    t.fire()
    expect(FakeES.all).toHaveLength(2)
    expect(FakeES.all[1]!.url).toBe('/events?t=OK')
    // It fails again before open: the wait doubles.
    FakeES.all[1]!.readyState = 2
    FakeES.all[1]!.emit('error')
    await flush()
    expect(t.timers.map((x) => x.ms)).toEqual([2000])
    t.fire()
    // An open resets the backoff, and a snapshot makes it live.
    const third = FakeES.all[2]!
    third.emit('open')
    third.emit('snapshot', { data: JSON.stringify(snap(1)) })
    expect(t.states.at(-1)).toBe('live')
    third.readyState = 2
    third.emit('error')
    await flush()
    expect(t.timers.map((x) => x.ms)).toEqual([1000])
  })

  it('an error after open while the browser reconnects does not probe', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 200 }))
    const t = setup({ stored: { 'orrery.ticket': 'OK' }, fetch: fetchFn })
    await flush()
    const es = FakeES.all[0]!
    es.emit('open')
    es.emit('error')
    await flush()
    expect(fetchFn).not.toHaveBeenCalled()
    expect(t.states.at(-1)).toBe('disconnected')
    expect(t.timers).toHaveLength(0)
  })

  it('a pair code refused as bad is unpaired at once, with no retry', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ error: 'bad pair code' }), { status: 403 }))
    const t = setup({ hash: '#pair=bad', fetch: fetchFn })
    await flush()
    expect(t.states.at(-1)).toBe('unpaired')
    expect(t.timers).toHaveLength(0)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('a pair refused as another user retries once after 500 ms, then shows other-user', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ error: 'not the same user' }), { status: 403 }))
    const t = setup({ hash: '#pair=code1', fetch: fetchFn })
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(t.timers.map((x) => x.ms)).toEqual([500])
    expect(t.states.at(-1)).toBe('connecting')
    t.fire()
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(JSON.parse((fetchFn.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({ code: 'code1' })
    expect(t.states.at(-1)).toBe('other-user')
    expect(t.timers).toHaveLength(0)
    expect(t.storage.getItem('orrery.ticket')).toBeNull()
    expect(FakeES.all).toHaveLength(0)
  })

  it('a pair refused as another user drops an old stored ticket', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ error: 'not the same user' }), { status: 403 }))
    const t = setup({ hash: '#pair=code1', stored: { 'orrery.ticket': 'OLD' }, fetch: fetchFn })
    await flush()
    t.fire()
    await flush()
    expect(t.states.at(-1)).toBe('other-user')
    expect(t.storage.getItem('orrery.ticket')).toBeNull()
  })

  it('a network failure on the other-user retry does not give a second other-user retry', async () => {
    let n = 0
    const fetchFn = vi.fn(async () => {
      if (n++ === 1) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ error: 'not the same user' }), { status: 403 })
    })
    const t = setup({ hash: '#pair=code1', fetch: fetchFn })
    await flush()
    t.fire() // the other-user retry: a network failure
    await flush()
    t.fire() // the network retry: refused again
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(3)
    expect(t.states.at(-1)).toBe('other-user')
    expect(t.timers).toHaveLength(0)
  })

  it('a pair refused as another user that works on the retry opens the stream', async () => {
    let n = 0
    const fetchFn = vi.fn(async () =>
      n++ === 0
        ? new Response(JSON.stringify({ error: 'not the same user' }), { status: 403 })
        : new Response(JSON.stringify({ ticket: 'T3.sig' }), { status: 200 }),
    )
    const t = setup({ hash: '#pair=code1', fetch: fetchFn })
    await flush()
    t.fire()
    await flush()
    expect(t.states).not.toContain('other-user')
    expect(t.storage.getItem('orrery.ticket')).toBe('T3.sig')
    expect(FakeES.all[0]!.url).toBe('/events?t=T3.sig')
  })

  it('a pair refused as another user, then as a bad code, is unpaired', async () => {
    let n = 0
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ error: n++ === 0 ? 'not the same user' : 'bad pair code' }), { status: 403 }),
    )
    const t = setup({ hash: '#pair=code1', fetch: fetchFn })
    await flush()
    t.fire()
    await flush()
    expect(t.states.at(-1)).toBe('unpaired')
    expect(t.timers).toHaveLength(0)
  })

  it('a network failure of POST /pair retries while the code is younger than 60 s, then is unpaired', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const t = setup({ hash: '#pair=code1', fetch: fetchFn })
    await flush()
    expect(t.states.at(-1)).toBe('disconnected')
    expect(t.timers).toHaveLength(1)
    t.advance(30_000)
    t.fire()
    await flush()
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(JSON.parse((fetchFn.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({ code: 'code1' })
    expect(t.timers).toHaveLength(1)
    t.advance(30_000)
    t.fire()
    await flush()
    expect(t.states.at(-1)).toBe('unpaired')
    expect(t.timers).toHaveLength(0)
    expect(FakeES.all).toHaveLength(0)
  })

  it('a POST /pair that works on a retry opens the stream', async () => {
    let n = 0
    const fetchFn = vi.fn(async () => {
      if (n++ === 0) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ ticket: 'T2.sig' }), { status: 200 })
    })
    const t = setup({ hash: '#pair=code1', fetch: fetchFn })
    await flush()
    t.fire()
    await flush()
    expect(t.storage.getItem('orrery.ticket')).toBe('T2.sig')
    expect(FakeES.all[0]!.url).toBe('/events?t=T2.sig')
  })

  it('ignores a snapshot with bad JSON or another version', async () => {
    const t = setup({ stored: { 'orrery.ticket': 'OK' } })
    await flush()
    const es = FakeES.all[0]!
    es.emit('snapshot', { data: '{nope' })
    es.emit('snapshot', { data: JSON.stringify({ ...snap(1), v: 2 }) })
    expect(t.snaps).toHaveLength(0)
  })
})

describe('nextState', () => {
  it('connecting to live on a snapshot', () => {
    expect(nextState('connecting', 'snapshot', 0)).toBe('live')
  })
  it('live to stale after 15 000 ms', () => {
    expect(nextState('live', 'tick', 15_000)).toBe('live')
    expect(nextState('live', 'tick', 15_001)).toBe('stale')
  })
  it('new-session to stale after 15 000 ms', () => {
    expect(nextState('new-session', 'tick', 15_000)).toBe('new-session')
    expect(nextState('new-session', 'tick', 15_001)).toBe('stale')
  })
  it('stale to new-session on an empty snapshot', () => {
    expect(nextState('stale', 'empty-session', 0)).toBe('new-session')
  })
  it('stale to live on a snapshot', () => {
    expect(nextState('stale', 'snapshot', 0)).toBe('live')
  })
  it('error gives disconnected, and a snapshot recovers', () => {
    expect(nextState('live', 'error', 0)).toBe('disconnected')
    expect(nextState('disconnected', 'snapshot', 0)).toBe('live')
  })
  it('empty session gives new-session, and a normal snapshot gives live', () => {
    expect(nextState('live', 'empty-session', 0)).toBe('new-session')
    expect(nextState('new-session', 'snapshot', 0)).toBe('live')
  })
  it('other-user stays through tick, error and unauthorized', () => {
    expect(nextState('connecting', 'other-user', 0)).toBe('other-user')
    expect(nextState('other-user', 'tick', 99_999)).toBe('other-user')
    expect(nextState('other-user', 'error', 0)).toBe('other-user')
    expect(nextState('other-user', 'unauthorized', 0)).toBe('other-user')
  })
  it('unauthorized gives unpaired, and unpaired stays through tick and error', () => {
    expect(nextState('connecting', 'unauthorized', 0)).toBe('unpaired')
    expect(nextState('unpaired', 'tick', 99_999)).toBe('unpaired')
    expect(nextState('unpaired', 'error', 0)).toBe('unpaired')
  })
})
