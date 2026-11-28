// The Snapshot contract, version 1.
// The plugin writes snapshots. The web page reads them.
// The web page knows nothing about Claude Code beyond this file.

export const SNAPSHOT_VERSION = 1

export type Status =
  | 'forming'
  | 'running'
  | 'waiting'
  | 'waiting-children'
  | 'idle'
  | 'done'
  | 'failed'
  | 'stopped'

export type AgentRow = {
  /** 'main' for the main agent. */
  id: string
  /** null for main. 'main' for a top-level subagent. */
  parentId: string | null
  /** name ?? description ?? type, at most 40 characters. */
  name: string
  /** One line, at most 80 characters. */
  label: string
  /** Model id. null when not known. */
  model: string | null
  /** effort ?? lastRequest.effort. null when not known. */
  effort: string | number | null
  /** Context tokens. For subagents, this is an estimate. */
  tokens: number | null
  /** Context window in tokens. */
  window: number | null
  /** Epoch ms. */
  start: number
  /** The plugin sets this at the first ended status. */
  endedAt: number | null
  status: Status
}

export type Snapshot = {
  v: typeof SNAPSHOT_VERSION
  /** Epoch ms when the plugin read the data. */
  t: number
  session: {
    startedAt: number
    /** usage.cost?.usd. An estimate. The page shows it with ≈. */
    costUsd: number | null
    /** $.agent.limits().depth */
    depthLimit: number | null
  }
  agents: AgentRow[]
}

/** A snapshot with no agents. The page shows "new session" for it. */
export function emptySession(t: number): Snapshot {
  return {
    v: SNAPSHOT_VERSION,
    t,
    session: { startedAt: t, costUsd: null, depthLimit: null },
    agents: [],
  }
}
