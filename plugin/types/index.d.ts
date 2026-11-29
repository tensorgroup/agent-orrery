// The state contract of agent-orrery: every value the plugin keeps in $.state.
// $.state stays across a module reload. Module variables do not.

/** The bridge child, so that a reload can start it again on the same port with the same secret. */
export type BridgeState = {
  /** True after the first /orrery-in-browser. Then session.start starts the bridge again. */
  wanted: boolean
  /** 8 hex characters. The socket name comes from it. */
  id: string | null
  /** The TCP port of the last ready line. */
  port: number | null
  /** The Unix socket path of the last ready line. */
  socket: string | null
  /** 32 random bytes as hex. It goes to the bridge on standard input only. */
  secret: string | null
}

/** The applied model and effort of the main loop, from turn.step. */
export type MainState = {
  model: string | null
  effort: string | number | null
}

/** What the terminal pane shows: the live agents or the made-up demo. */
export type PaneMode = 'live' | 'demo'

/** The terminal pane, so that a reload keeps its mode. */
export type PaneState = {
  /** True while the pane is open. */
  open: boolean
  mode: PaneMode
  /** Epoch ms when the demo started. null in live mode. */
  demoT0: number | null
  /** True when the command that opened it ran with NO_COLOR: the pane shows the list only. */
  colorless: boolean
}

/** The session's agent-visualizer start-up record (hooks/agent-visualizer.ts `Startup`). */
export type Startup = {
  phase: 'none' | 'claiming' | 'settling' | 'done'
  at: number
  off: string[]
  claimers: string[]
  open: boolean
}

/**
 * What an agent visualizer writes under its own `agentVisualizer` key (shape
 * 'agent-visualizer-1') when it opens its view. See hooks/agent-visualizer.ts.
 */
export type Announce = {
  title: string
  command: string
  /** Epoch ms. */
  openedAt: number
  /** True when the view opened by itself at session start. */
  isAuto: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'agent-orrery': {
      bridge: Shaped<BridgeState>
      main: Shaped<MainState>
      pane: Shaped<PaneState>
      agentVisualizer: Shaped<Announce>
      startup: Shaped<Startup>
      agentVisualizerClaim: Shaped<{ at: number }>
    }
  }
}
