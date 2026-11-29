# Agent Orrery in the terminal: design

Date: 2026-11-29. Status: built on branch `feat/terminal-pane`; waiting for review.

## Intent

Billy wants the orrery inside Claude Code, as a terminal pane beside the chat, the way other
visualization mods do. He wants to see everything together, and he will use it more often than
the browser tab. He sometimes works over SSH, so the pane must work with no browser and no
image protocol. Rough graphics are fine, but the pane must look fun and lively.

## Goals

- `/orrery` opens a Claude Code pane that shows the live orrery: sun, planets, moons, orbits,
  trails and status effects, animated.
- The pane works in any truecolor terminal, over SSH and in tmux. It uses text cells only.
- The pane shows exact numbers next to the picture: a list with model, effort, context fill,
  tokens, age and status of each agent.
- `/orrery demo` shows the made-up demo agents in the pane.
- The browser view stays. It moves to `/orrery-in-browser [demo]`.
- One visualization pane at a time: when another visualization mod opens its pane, the orrery
  pane closes, and the reverse.

## Non-goals

- No new data. The pane shows what the browser page shows, from the same snapshot.
- No mouse picking or camera control in version 1.
- No pixel images (kitty or iTerm2 graphics). Text cells only.

## Anti-goals

- The pane must not slow the session. A frame must be cheap, and an unchanged frame is skipped.
- The public repo must not name any private mod of Billy's.

## Constraints

- The marketplace ships only `plugin/`. Code that the pane uses must live there.
- The module has no DOM and no Node: only `$`.
- The `bridge-1` state shape and its `wanted` field keep their meaning. An installed mod reads them.
- `Raster` paints at most 1024 distinct color pairs at once. The renderer uses a fixed palette.

## Approaches

1. **Raster element with half-block pixels (picked).** One `Raster` cell holds two pixels: `▀`
   with the top pixel as foreground and the bottom pixel as background. The module renders a
   small frame buffer and repaints it with `$.ui.blit` on a timer. Pure text, so it works over
   SSH. Smooth motion, shaded spheres and a glowing sun are possible.
2. **Box and Text glyphs only.** Simple, but every frame is a
   full redraw of the tree, and bodies are single glyphs. Less fun.
3. **Image element (kitty or iTerm2 graphics).** The best picture, but it fails over plain SSH
   and in many terminals. It goes against the SSH goal.

The picked approach falls back to approach 2 (a text list only) where the surface has no `Raster`.

## Design

- **Shared simulation.** Move `web/src/sim/*` and the pure demo snapshot generator into
  `plugin/sim/`. The web page imports them from there, as it already imports `plugin/contract/`.
- **One poll.** The module reads the agent data once a second while the pane is open or the
  bridge is up. Each snapshot goes to the pane world, and to the bridge when it is up. `/clear`
  resets both.
- **Pane loop.** While the pane is open and placed, a timer steps the world and blits the
  frame about 15 times a second. A changed pane size redraws with `$.ui.invalidate`. A close,
  by the person or by the plugin, stops the timer. After a module reload, `$.ui.panes()` tells
  whether the pane is still open, and the loop starts again.
- **Projection.** The view looks down at the orbital plane at an angle, so orbits are ellipses.
  Radii and orbit sizes are fitted to the pane, not taken 1:1 from the web camera, so moons
  stay apart from their planets. Bodies are depth-sorted: a planet passes behind the sun.
- **Look.** A starfield that twinkles. A sun with a glowing corona that flickers. Shaded
  planets lit from the sun, with a surface per model family (Haiku ice, Sonnet ocean, Opus
  banded gas giant, Fable crystal, other rocky). Orbit rings as dim dots. A trail behind each
  body that grows with run time. Short name labels drawn in cells next to each planet.
- **Status cues.** Forming: grows from a glow. Waiting or idle: dims. Done: spirals into its
  parent (the sim already does this). Failed: a red burst that fades. Stopped: grey fade.
  Context fill at 80% or more: a red pulsing halo.
- **Numbers.** Under the picture (or beside it in a wide pane): a header with session time,
  cost (`≈`), agents working; then an agent tree with model, effort ticks, a fill bar, tokens,
  age and status.
- **Commands.** `/orrery [demo]` opens the pane, live or demo. `/orrery-in-browser [demo]`
  does what `/orrery` did before. The pane opens at session start when the shared rule says so
  (see below), or when asked. After a reload it stays as it was.
- **One visualization at a time.** The shared agent-visualizer rule, below, decides it.

## Changes after the design review

A design review found these gaps. The rules below close them.

- **The poll belongs to its consumers.** Today the poll lives inside the bridge code: `tick`
  returns at once with no bridge, and `markDown` cancels it. The poll now runs while the
  live pane is open or the bridge is up. A bridge failure stops only the bridge. The bridge
  keeps its own "last sent" record for its 5 s resend. `/clear` resets the pane world with
  or without a bridge.
- **`/orrery` needs no Node and starts no bridge.** It does not set `bridge.wanted`. The Node
  check, the bridge, the pairing and the `isTerminalOnly` flag stay with `/orrery-in-browser`.
- **One visualization at a time: the shared agent-visualizer rule.** Other agent
  visualizer plugins use a shared rule, in a file that each plugin keeps a copy of
  (`plugin/hooks/agent-visualizer.ts`). Agent Orrery follows that rule, so all agent
  visualizers act the same way:
  - The keyword `agent-visualizer` in `plugin.json`, and two `userConfig` fields:
    `agentVisualizerAutoOpen` (default true) and `agentVisualizerClaimed` (hidden).
  - The first session after an install turns auto-open off in the other agent visualizers,
    with a toast. `/orrery auto on|off` sets the field.
  - On each open the plugin writes its own `agentVisualizer` key (shape `agent-visualizer-1`,
    `{ title, command, openedAt, isAuto }`). It never writes on close or on `/clear`.
  - When another plugin writes that key, the orrery closes its pane and says so in a toast.
    It acts only after `next(e)` returns a landed write. It adds one rule: it closes only
    when the other `openedAt` is not older than its own, and a tie goes to the plugin name
    that sorts first. So two opens at the same moment never close both panes.
  - The test kit cannot raise another plugin's `state.set`, so the tie rule is a pure,
    tested function, and a live tmux run checks the hook.
- **Pane state is kept.** A key `pane` (shape `pane-3`) holds `{ open, mode, demoT0, colorless }`.
  A reload keeps a demo pane in demo mode and a `NO_COLOR` pane list-only. The live poll never
  feeds a demo pane. The shared rule keeps the session's start-up in a key `startup` (shape
  `startup-1`, phases none, claiming, settling, done, written by compare-and-set). Once it is
  done, a plugin reload (a `/config` change, an update) never runs the start-up again, so a
  pane the person closed stays closed. A key `agentVisualizerClaim` lets claimers hear each
  other. An auto-open cannot see `NO_COLOR`, because it has no command presentation: it draws
  the picture.
- **Frame lifecycle.**
  - The `ui.render` hook records the mounted raster size. The loop blits only at that size.
    After a `deny`, it waits for the next render.
  - The loop runs at about 12 frames a second. It skips a frame whose cells did not change,
    and it never has two blits in flight.
  - It pauses while the pane is not shown (`$.ui.panes()` `isShown`), and stops on close.
  - The text around the raster redraws once a second with `$.ui.invalidate`, not every frame.
- **Colors.** Each channel is quantized to 4 bits. A test asserts that the demo and a 40-body
  load fixture stay under 1024 color pairs. Above the cap the terminal paints the nearest
  pair, which is a soft failure.
- **Labels.** Label cells hold printable ASCII only. Any other character shows as `·`. A
  Raster with a cell that is not width 1 is refused whole.
- **Fallback.** Where the surface has no `Raster`, or the command runs with `NO_COLOR`, the
  pane shows the text list only.
- **tmux.** tmux passes 24-bit color only with `Tc` or `RGB` in `terminal-overrides`. The
  README says so.
- **Shared formatters.** `web/src/ui/format.ts` moves to `plugin/sim/format.ts`, so the page and
  the pane format ages, tokens and model names the same way.
- **Renames.** Every "Run /orrery again" text, the README table and the plugin description
  change with the command.

## Left to the builder

- The exact palette, sizes, frame rate and layout breakpoints.
- How labels avoid each other.
- The test split between pure renderer tests and `claude plugin test` hook tests.
