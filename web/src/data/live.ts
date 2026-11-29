// The live data source. It pairs with the bridge once, then reads snapshots over SSE.
import { SNAPSHOT_VERSION, type Snapshot } from '../../../plugin/contract/snapshot'

export type ConnState = 'connecting' | 'live' | 'stale' | 'disconnected' | 'unpaired' | 'new-session' | 'other-user'
export type ConnEvent = 'open' | 'snapshot' | 'empty-session' | 'error' | 'unauthorized' | 'other-user' | 'tick'
export type Source = {
  subscribe(onSnapshot: (s: Snapshot) => void, onState: (s: ConnState) => void): () => void
}

export const TICKET_KEY = 'orrery.ticket'
export const STALE_MS = 15_000
/** A pair code works for 60 s. The page retries a failed POST /pair only while the code is younger. */
export const CODE_LIFE_MS = 60_000
const RETRY_MS = 1_000
/** The wait before the one retry of a pair that the bridge refused as another user. */
const SAME_USER_RETRY_MS = 500
/** The 403 body text of the bridge's same-user check (plugin/bridge/server.mjs). */
const NOT_SAME_USER = 'not the same user'
const RETRY_MAX_MS = 30_000
/** EventSource.CLOSED. The browser does not reconnect a source in this state. */
const ES_CLOSED = 2

/** Read the pair code from the URL fragment. Remove the fragment from the address bar. */
export function readPairCode(loc: Location, hist: History): string | null {
  const m = /(?:^#|&)pair=([^&]+)/.exec(loc.hash)
  if (!m) return null
  hist.replaceState(null, '', loc.pathname + loc.search)
  return decodeURIComponent(m[1]!)
}

export function nextState(prev: ConnState, ev: ConnEvent, sinceSnapshotMs: number): ConnState {
  if ((prev === 'unpaired' || prev === 'other-user') && ev !== 'snapshot') return prev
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
    case 'other-user':
      return 'other-user'
    case 'tick':
      return (prev === 'live' || prev === 'new-session') && sinceSnapshotMs > STALE_MS ? 'stale' : prev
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
  setTimeout?: typeof setTimeout
}

export function connectLive(opts: Opts): Source {
  return {
    subscribe(onSnapshot, onState) {
      let state: ConnState = 'connecting'
      let lastSnapshotAt = opts.now()
      let es: EventSource | null = null
      let timer: ReturnType<typeof setInterval> | null = null
      let closed = false
      let failures = 0
      const later = opts.setTimeout ?? globalThis.setTimeout
      /** The next wait: 1 s, then twice as long each time, at most 30 s. */
      const backoff = (): number => Math.min(RETRY_MS * 2 ** failures++, RETRY_MAX_MS)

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
          failures = 0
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
          const isDead = source.readyState === ES_CLOSED
          // After an open, the browser reconnects a source that is not closed.
          if (opened && !isDead) {
            step('error')
            return
          }
          // EventSource cannot read a status code. Probe once to find a 401.
          void probe(ticket, source, isDead)
        })
      }

      /** A 401 is unpaired. Otherwise it is disconnected, and a closed source opens again after a wait. */
      const probe = async (ticket: string, source: EventSource, isDead: boolean) => {
        const ctl = new AbortController()
        let status = 0
        try {
          status = (await opts.fetch(`/events?t=${encodeURIComponent(ticket)}`, { signal: ctl.signal })).status
        } catch {
          // No answer: the bridge is not there now.
        }
        ctl.abort()
        if (closed || es !== source) return
        if (status === 401) {
          unpair()
          return
        }
        step('error')
        if (!isDead) return
        source.close()
        later(() => {
          if (!closed && es === source) open(ticket)
        }, backoff())
      }

      /**
       * POST the pair code. A network failure retries after a wait while the code is younger than 60 s.
       * A 403 from the same-user check retries once after 500 ms: the check does not use up the code,
       * and one /proc read can miss the row of the connection.
       */
      const pairWith = async (code: string, codeAt: number, isRetry = false): Promise<void> => {
        let ticket: string | null = null
        let isOtherUser = false
        try {
          const res = await opts.fetch('/pair', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code }),
          })
          if (res.ok) {
            const body = (await res.json()) as { ticket?: unknown }
            if (typeof body.ticket === 'string') ticket = body.ticket
          } else if (res.status === 403) {
            const body = (await res.json().catch(() => null)) as { error?: unknown } | null
            isOtherUser = body?.error === NOT_SAME_USER
          }
        } catch {
          if (closed) return
          if (opts.now() - codeAt >= CODE_LIFE_MS) {
            step('unauthorized')
            return
          }
          step('error')
          later(() => {
            if (closed) return
            if (opts.now() - codeAt >= CODE_LIFE_MS) step('unauthorized')
            else void pairWith(code, codeAt, isRetry)
          }, backoff())
          return
        }
        if (closed) return
        if (isOtherUser && !isRetry) {
          later(() => {
            if (!closed) void pairWith(code, codeAt, true)
          }, SAME_USER_RETRY_MS)
          return
        }
        if (isOtherUser) {
          opts.storage.removeItem(TICKET_KEY)
          step('other-user')
          return
        }
        failures = 0
        if (ticket) opts.storage.setItem(TICKET_KEY, ticket)
        else opts.storage.removeItem(TICKET_KEY)
        go(ticket)
      }

      const go = (ticket: string | null) => {
        if (closed) return
        if (!ticket) {
          step('unauthorized')
          return
        }
        open(ticket)
      }

      const start = async () => {
        const code = readPairCode(opts.loc, opts.hist)
        if (code) await pairWith(code, opts.now())
        else go(opts.storage.getItem(TICKET_KEY))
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
