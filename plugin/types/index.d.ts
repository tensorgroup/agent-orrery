// The state contract of agent-orrery: every value the plugin keeps in $.state.
// $.state stays across a module reload. Module variables do not.

/** The bridge child, so that a reload can start it again on the same port with the same secret. */
export type BridgeState = {
  /** True after the first /orrery. Then session.start starts the bridge again. */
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

declare module 'claude-code' {
  interface PluginState {
    'agent-orrery': {
      bridge: Shaped<BridgeState>
      main: Shaped<MainState>
    }
  }
}
