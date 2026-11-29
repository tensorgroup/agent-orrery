import type { Snapshot } from '../../../plugin/contract/snapshot'
import type { ConnState } from '../data/live'
import { fmtAge, fmtEffort, fmtPct, modelLabel } from '../../../plugin/sim/format'

const CONN_TEXT: Record<ConnState, string> = {
  connecting: 'connecting',
  live: 'live',
  stale: 'stale',
  disconnected: 'disconnected',
  unpaired: 'not paired',
  'new-session': 'new session',
  'other-user': 'refused',
}

export function renderHeader(el: HTMLElement, s: Snapshot, conn: ConnState, now: number): void {
  const main = s.agents.find((a) => a.id === 'main')
  const cost = s.session.costUsd === null ? '—' : `≈ $${s.session.costUsd.toFixed(2)}`
  const items: [string, string][] = [
    ['model', modelLabel(main?.model ?? null)],
    ['effort', fmtEffort(main?.effort ?? null)],
    ['fill', fmtPct(main?.tokens ?? null, main?.window ?? null)],
    ['time', fmtAge(now - s.session.startedAt)],
    ['cost', cost],
    ['conn', CONN_TEXT[conn]],
  ]
  const spans = items.map(([k, v]) => {
    const span = document.createElement('span')
    span.className = `hd hd-${k}`
    if (k === 'conn') span.dataset.state = conn
    span.textContent = v
    return span
  })
  el.replaceChildren(...spans)
}
