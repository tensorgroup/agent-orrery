// The live data source. It pairs with the bridge once, then reads snapshots over SSE.
import { SNAPSHOT_VERSION, type Snapshot } from '../../../contract/snapshot'

export type ConnState = 'connecting' | 'live' | 'stale' | 'disconnected' | 'unpaired' | 'new-session'
export type ConnEvent = 'open' | 'snapshot' | 'empty-session' | 'error' | 'unauthorized' | 'tick'
export type Source = {
  subscribe(onSnapshot: (s: Snapshot) => void, onState: (s: ConnState) => void): () => void
}

export const TICKET_KEY = 'orrery.ticket'
export const STALE_MS = 15_000

/** Read the pair code from the URL fragment. Remove the fragment from the address bar. */
export function readPairCode(loc: Location, hist: History): string | null {
  const m = /(?:^#|&)pair=([^&]+)/.exec(loc.hash)
  if (!m) return null
  hist.replaceState(null, '', loc.pathname + loc.search)
  return decodeURIComponent(m[1]!)
}

export function nextState(prev: ConnState, ev: ConnEvent, sinceSnapshotMs: number): ConnState {
  if (prev === 'unpaired' && ev !== 'snapshot') return 'unpaired'
  switch (ev) {
    case 'open':
      return prev === 'disconnected' ? 'connecting' : prev
    case 'snapshot':
      return 'live'
    case 'empty-session':
      return 'new-session'
    case 'error':
      return 'disconnected'
    case 'unauthorized':
      return 'unpaired'
    case 'tick':
      return prev === 'live' && sinceSnapshotMs > STALE_MS ? 'stale' : prev
  }
}

type Opts = {
  fetch: typeof fetch
  EventSource: typeof EventSource
  storage: Storage
  now: () => number
  loc: Location
  hist: History
  setInterval: typeof setInterval
}

export function connectLive(opts: Opts): Source {
  return {
    subscribe(onSnapshot, onState) {
      let state: ConnState = 'connecting'
      let lastSnapshotAt = opts.now()
      let es: EventSource | null = null
      let timer: ReturnType<typeof setInterval> | null = null
      let closed = false

      const step = (ev: ConnEvent) => {
        const next = nextState(state, ev, opts.now() - lastSnapshotAt)
        if (next !== state) {
          state = next
          onState(state)
        }
      }
      const unpair = () => {
        opts.storage.removeItem(TICKET_KEY)
        es?.close()
        es = null
        step('unauthorized')
      }

      const open = (ticket: string) => {
        const source = new opts.EventSource(`/events?t=${encodeURIComponent(ticket)}`)
        es = source
        let opened = false
        source.addEventListener('open', () => {
          opened = true
          step('open')
        })
        source.addEventListener('snapshot', (e) => {
          let snap: Snapshot
          try {
            snap = JSON.parse((e as MessageEvent).data) as Snapshot
          } catch {
            return
          }
          if (snap?.v !== SNAPSHOT_VERSION || !Array.isArray(snap.agents)) return
          lastSnapshotAt = opts.now()
          step(snap.agents.length === 0 ? 'empty-session' : 'snapshot')
          onSnapshot(snap)
        })
        source.addEventListener('error', () => {
          if (closed || es !== source) return
          if (opened) {
            step('error')
            return
          }
          // EventSource cannot read a status code. Probe once to find a 401.
          void probe(ticket, source)
        })
      }

      const probe = async (ticket: string, source: EventSource) => {
        const ctl = new AbortController()
        try {
          const res = await opts.fetch(`/events?t=${encodeURIComponent(ticket)}`, { signal: ctl.signal })
          ctl.abort()
          if (closed || es !== source) return
          if (res.status === 401) unpair()
          else step('error')
        } catch {
          ctl.abort()
          if (!closed && es === source) step('error')
        }
      }

      const start = async () => {
        const code = readPairCode(opts.loc, opts.hist)
        let ticket: string | null = null
        if (code) {
          try {
            const res = await opts.fetch('/pair', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ code }),
            })
            if (res.ok) {
              const body = (await res.json()) as { ticket?: unknown }
              if (typeof body.ticket === 'string') ticket = body.ticket
            }
          } catch {
            if (!closed) step('error')
            return
          }
          if (ticket) opts.storage.setItem(TICKET_KEY, ticket)
          else opts.storage.removeItem(TICKET_KEY)
        } else {
          ticket = opts.storage.getItem(TICKET_KEY)
        }
        if (closed) return
        if (!ticket) {
          step('unauthorized')
          return
        }
        open(ticket)
      }

      onState(state)
      timer = opts.setInterval(() => step('tick'), 1000)
      void start()

      return () => {
        closed = true
        es?.close()
        if (timer !== null) clearInterval(timer)
      }
    },
  }
}
