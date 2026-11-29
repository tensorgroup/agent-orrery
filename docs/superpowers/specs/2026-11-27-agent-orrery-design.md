# Agent Orrery: design

Date: 2026-11-27. Status: revised after design and plan review (revision 3).

## Intent

Agent Orrery shows the agents of a Claude Code session as a 3D solar system.

- The main agent is the sun.
- A subagent of the main agent is a planet that orbits the sun.
- A subagent of a subagent is a moon that orbits its planet. Deeper levels are moons of
  moons.

The goal is a live picture that is beautiful and also correct to read. A person must see at
a glance: which agents run, which agent started which, how full each context is, how long
each agent has run, and which model and effort each agent uses. Exact numbers are always one
hover, tap or key press away.

The project is open source (MIT). It is a sibling of Capybara Onsen and uses the same data
sources. It is a new project, not a theme of Capybara Onsen, because it needs a browser for
WebGL.

## Goals

1. Planets with weather: cloud layers that move, storms, and lightning at high effort.
2. Moons with craters, rilles (long lines), relief shading, and eclipse shadows.
3. Body size follows context size.
4. Gravity that responds to size. When a body grows, its orbit neighbors move out to give it
   room, its moons move out, and its parent wobbles more around the center of mass.
5. Orbital motion that follows Kepler's laws: a closer body orbits faster, and a heavier
   parent makes bodies at the same distance orbit faster. Planets spin on their axes. Moons
   are tidally locked to their planets.
6. Live data from a running Claude Code session, with no network traffic off the machine.
7. A demo mode with made-up agents, repeatable from a seed, for development and screenshots.

## Non-goals (version 1)

- A view in the terminal pane. A pane cannot run WebGL (see Later).
- The desktop app, `-p` runs and SDK sessions. `$.process` is CLI only.
- Windows. macOS and Linux only in version 1.
- A history or timeline view. The transit-map idea in `docs/IDEAS.md` covers that later.
- More than one session in one view.
- Real astronomical scale, and a free N-body simulation (see Physics).

## Anti-goals (failure even if it works)

- A picture that is pretty but cannot be read: model, context and age must be clear.
- Chaotic orbits: bodies that collide, cross orbits, get ejected, or jump when data changes.
- Data that leaves the machine, or a server that another machine or a web page can use.
- A frame rate that makes the fan run on a laptop: the target is 60 fps on an Apple M-series
  laptop, both for an overview of 20 bodies and for a close-up of one planet that fills the
  window.

## Constraints (verified against the plugin API types, build 2.1.332)

- The plugin module has no DOM and no Node. It reaches the system only through `$`.
- `$.agent.list()` gives subagents and teammates, **not the main agent**. Each entry has `id`,
  `parentId` (absent when the main loop started it), `model?`, `effort?` (absent when it uses
  the session's), `contextWindowSize?`, `tokenCount`, `startTime`, `status`, `taskStatus`,
  `type`, `name?`, `description`, `label` (model text, can hold line breaks), and
  `lastRequest?` (with the applied `model` and `effort`).
- An ended agent stays in the list for some seconds, and it can resume under the same id. A
  workflow's agents are not in the list.
- `$.agent.limits().depth` is the nesting limit (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`). If it
  is 1, live sessions have no moons.
- The main agent comes from `$.session.usage()` (context tokens and window, start time, cost)
  and from a `turn.step` hook on the main loop (`agentId` absent), which gives the applied
  `model` id and `effort`. `$.session.model()` gives only a display string, so it is the
  fallback.
- `$.process.spawn`: the child dies when the loop ends or the module unloads. Output pieces are
  not lines. The default `cwd` is the session's folder. Standard input is closed.
- `$.http.fetch` can send over a Unix socket (`socketPath`, about 100 bytes at most).
- `turn.step` is a streaming event: its hook must be an `async function*` that returns
  `yield* next(e)`.
- `$.fs` cannot make folders with a mode. The plugin uses `mkdir` and `chmod` through
  `$.process.run`.
- The plugin data folder is shared by all sessions, so each bridge gets its own socket name.
- `$.plugin.root` is the plugin's absolute folder.
- `session.start` fires again on each reload. `$.state` stays across a reload; module
  variables do not.
- Privacy, as in Capybara Onsen: nothing leaves the machine. three.js is an npm dependency in
  the bundle; the page loads nothing from a CDN; all surfaces are procedural.
- Node 22 or later on `PATH`, for the bridge.

## Approaches

| Approach | What it gives | Problem |
| --- | --- | --- |
| **A. Browser page with three.js, fed by a plugin through a local bridge** (chosen) | Full WebGL: shaders, bloom, shadows, mouse control. The plugin has live data. | The scene is in a browser tab, not beside the chat. |
| B. Render in the terminal pane | The scene is beside the chat. | The pane has no WebGL. Frames must come from a headless browser through files, in Ghostty and kitty only. Good as a later add-on to A. |
| C. Desktop-app `Shader` element | Native in the desktop app. | One fragment shader with at most 8 numeric inputs cannot show a list of bodies with labels. Desktop only. |
| D. Standalone page that reads transcript files | No plugin. | No live status, effort or window. More parsing, worse data. |

Decision: A. It is the only approach that gives the requested look, and B can reuse it later.

## Package layout

The `plugin/` folder is the plugin. A marketplace install copies only `plugin/`, so the built
page must be in it. `plugin/` holds no `package.json` and no lockfile, so the install runs no
`npm install`. The dev toolchain stays at the repository root.

```
.claude-plugin/marketplace.json                 the marketplace ("source": "./plugin")
plugin/.claude-plugin/plugin.json               the plugin manifest
plugin/hooks/hooks.json, plugin/hooks/register.ts  the plugin module
plugin/hooks/*.ts                               mapping to the Snapshot contract (pure, tested)
plugin/contract/snapshot.ts                     the Snapshot contract
plugin/bridge/server.mjs                        the bridge (Node, no dependencies)
plugin/web/dist/                                the built page, committed at each release
web/src/                                        the page source (Vite + TypeScript + three.js)
web/src/sim/                                    pure TypeScript physics (no three.js; unit tested)
```

## Architecture

```
Claude Code session (CLI)
  └─ plugin
       ├─ /orrery: checks node, starts the bridge if it is not up, opens the page
       ├─ turn.step hook (main loop): keeps the applied main model and effort
       ├─ every 1 s while the bridge is up: builds a Snapshot, POSTs it if it changed
       └─ session.end (reason clear): sends an empty "new session" snapshot

bridge (node <plugin root>/bridge/server.mjs, cwd = plugin root)
  ├─ Unix socket in a private 0700 folder:  POST /snapshot   (the write path, plugin only)
  ├─ TCP 127.0.0.1:<port>, GET only:
  │    GET /            the built page, from an in-memory map of web/dist
  │    POST /pair       a one-time pairing code → a read ticket (the one TCP POST)
  │    GET /events?t=…  Server-Sent Events: the last snapshot at once, then each new one
  └─ exits when no snapshot comes for 30 s, or when the Claude Code process is gone
```

### Bridge life cycle

- The bridge starts on the first `/orrery`, never at `session.start`. Then `-p` and SDK
  sessions start nothing.
- The plugin keeps "bridge wanted", the port, the socket path and the read secret in
  `$.state`. After a module reload (which kills the child), `session.start` sees "bridge
  wanted" and starts the bridge again on the same port, with the same secret. Open pages
  reconnect by themselves (EventSource retry). If the port is taken, the bridge picks a new
  one, and `/orrery` must be run again; the page shows "disconnected".
- The plugin drains the spawn stream in a background task, never in the hook, and joins the
  pieces into lines. The first line is JSON: `{ port, socket, rotated, peerCheck }`.
  `peerCheck` is true when the bridge accepts `/pair` only from its own user (see Security).
- The plugin sends a snapshot when its content (without `t`) changed, else every 5 s. The
  bridge exits after 30 s with no snapshot, and it checks `CLAUDE_PID` every 5 s.
- `/orrery` checks for `node` 22 or later with `$.process.run(['node', '--version'])`, and it
  prints a clear message when node is missing.
- `/orrery` prints the URL. Its output is display-only (`isTextDisplayOnly: true`), so the
  URL does not go to the model. Only the user's terminal shows it.
- The opener is `open` on macOS. On Linux it is `xdg-open`: through `sh -c` with closed
  stdio, and `setsid -f xdg-open` when `setsid -f` works (so the browser does not stop at a
  reload); otherwise plain `xdg-open`. The target is `$1`, so the shell never parses it.
- On Linux with `peerCheck: true`, the bridge refuses `/pair` from a socket of any other user
  (see Security for the limits). Then `/orrery` gives the opener the
  `http://127.0.0.1:<port>/#pair=<code>` URL directly and writes no file. A snap or Flatpak
  browser (Ubuntu's default Firefox is a snap) cannot read a hidden home folder or the host
  `/tmp`, so it cannot open a redirect file there.
- On macOS, and on Linux with `peerCheck: false`, `/orrery` does not put the pairing URL on a
  command line, because other local users can read process arguments. It writes a small
  redirect HTML file (mode 0600) into the bridge's 0700 socket folder. The file holds only a
  `<meta http-equiv="refresh">` and a `location.replace` to the full URL, and loads nothing
  else. The plugin writes the file through `sh -c 'umask 077; …'` with the HTML on standard
  input. Then it opens the file path. The plugin deletes the file after 30 s, and when the
  bridge stops.
- The printed text is the same in all cases. If the open fails, the user opens the printed
  URL by hand.
- `/orrery demo` asks for no pairing code. It opens `http://127.0.0.1:<port>/?demo=1` with no
  fragment.
- When the bridge starts, an old socket that still answers can belong to a bridge that is
  stopping at a reload. The bridge probes it again every 100 ms for 3 s, then it stops with
  an error. It removes a socket that refuses the connection.
- Every socket POST from the plugin has a 3 s timeout. A connection error or a timeout marks
  the bridge down and stops it. An HTTP error answer skips that snapshot only.

### Security

Threats: another local user, a malicious web page in the same browser (CSRF, DNS rebinding),
and model-written text in agent labels.

- **The write path is a Unix socket** in a 0700 folder under the plugin's data folder (or a
  0700 temp folder when that path is too long). Only the session's user can write snapshots.
  TCP carries no write path.
- **The secret never goes on a command line.** The plugin gives it to the bridge on standard
  input (spawn `input`), because other local users can read process arguments.
- **Pairing.** The page URL carries a one-time pairing code in the fragment (`#pair=…`), which
  never goes to a server or to history. On macOS, and on Linux without the same-user check,
  the code never goes on a command line: the opener gets the path of a private redirect file
  (mode 0600, in the 0700 socket folder, deleted after 30 s). The demo page gets no code. The page posts the code to `/pair` and gets a read
  ticket. The code works once and only for 60 s. A network failure of that POST is retried
  while the code is younger than 60 s. The page removes the fragment with
  `history.replaceState` and keeps the ticket in `sessionStorage`. A ticket is
  `nonce.HMAC(secret, nonce)`, one for each pairing. The plugin keeps the secret in
  `$.state`, so a reconnect after a bridge restart on the same port still works. When the
  bridge must take a new port, it gets a new secret, and old tickets stop working.
- **Same-user check on Linux.** `/proc/net/tcp` and `/proc/net/tcp6` give the uid of every
  TCP socket, and every user can read them. On each `/pair` with a live code, the bridge finds
  the row of the client's end of the connection: local = the client's address and port,
  remote = the bridge's address and port, state ESTABLISHED. It refuses the request with 403
  unless that row's uid is the bridge's uid. No row, two rows with different uids, or a read
  error also give 403 (fail closed). A request with no live code gets 403 before any `/proc`
  read. The uid check runs before the code is used, so a refused request does not use up the
  code. The ready line says `peerCheck: true` only when `/proc/net/tcp` holds the bridge's own
  listening socket with its uid, and the host is not WSL. Then the opener gets the URL with
  the code directly.
- **Limits of the same-user check.** The bridge accepts pairing only from a socket that the
  same user owns. A forwarder that this user runs, and that other users can reach, makes its
  own socket to the bridge, so it defeats the check: another user who reads the code from the
  process arguments can pair through it. A forwarder is any program of this user that
  connects to the bridge for a client with no login: `socat`, `ssh -L`, mitmproxy, Burp, a
  local SOCKS or HTTP proxy. Such a pair gives the other user a read ticket, not only one
  code. The ticket stays valid until the bridge gets a new secret, so its read access lasts
  past the 60 s of the code. A new `/orrery` does not revoke it, and `/clear` and a module
  reload keep the secret. The bridge gets a new secret only when the saved port is taken and
  it moves to a new port, or when it starts in a session with no saved bridge record. A new
  Claude Code process is such a session: `$.state` is not kept on disk, and the bridge exits
  with Claude Code. On WSL the check is off (`/proc/sys/kernel/osrelease` holds `microsoft`
  or `WSL`, or `WSLInterop` is in `/proc/sys/fs/binfmt_misc`): a Windows browser reaches the
  bridge through a relay that runs as root, or that leaves no client row. So WSL keeps the
  redirect file and the v1 pairing. If `/proc/net/tcp` becomes unreadable after the start, pairing fails with 403 until the next bridge start. The `--proc-net <dir>`
  flag of the bridge is for tests only, and the plugin never passes it.
- Codes and tickets: 128 random bits or more (`crypto.randomBytes`), compared with
  `timingSafeEqual`.
- Every TCP request must have `Host: 127.0.0.1:<port>` or `localhost:<port>`. A request with
  an `Origin` other than the page's own is refused. No CORS headers.
- Headers: `Content-Security-Policy: default-src 'self'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`.
- Static files come from a fixed in-memory map of `web/dist`, so no path reaches the disk.
- A POST body is at most 256 KB.
- The page writes all agent text (name, label, model) with `textContent` only.

## The Snapshot contract (version 1)

```ts
type Status = 'forming' | 'running' | 'waiting' | 'waiting-children' | 'idle' | 'done' | 'failed' | 'stopped'

type Snapshot = {
  v: 1
  t: number                       // epoch ms when the plugin read the data
  session: {
    startedAt: number
    costUsd: number | null        // usage.cost?.usd; an estimate, shown with ≈
    depthLimit: number | null     // $.agent.limits().depth
  }
  agents: Array<{
    id: string                    // 'main' for the main agent
    parentId: string | null       // null for main; 'main' for a top-level subagent
    name: string                  // name ?? description ?? type, max 40 characters
    label: string                 // one line, max 80 characters
    model: string | null          // model id; null when not known
    effort: string | number | null  // effort ?? lastRequest.effort; null: not known
    tokens: number | null         // context tokens (an estimate for subagents)
    window: number | null         // context window in tokens
    start: number                 // epoch ms
    endedAt: number | null        // set by the plugin at the first ended status
    status: Status
  }>
}
```

Mapping rules, done in the plugin (pure functions, unit tested):

| Engine `status` | Snapshot `status` |
| --- | --- |
| `pending` | `forming` |
| `running` | `running` |
| `waiting`, with a child that runs | `waiting-children` (not dimmed) |
| `waiting`, else | `waiting` |
| `idle` | `idle` |
| `completed` | `done` |
| `failed` | `failed` |
| `killed` | `stopped` |

- The plugin sets `endedAt` at the first ended status. It drops the agent 10 s later. If the
  agent runs again under the same id, the plugin clears `endedAt`, and the body comes back.
- A child whose parent is not in the list attaches to its nearest listed ancestor, else to
  the sun.
- After a compaction, the main `tokens` can be absent. The plugin then holds the last value.
- The web app knows nothing about Claude Code beyond this contract, so other tools can feed it.

## Visual encoding

Each channel carries one reading.

| Data | Channel | Applies to |
| --- | --- | --- |
| Context tokens | Body radius | Sun, planets, moons |
| Context fill (tokens / window) | **Gauge ring**: a flat arc around the body, always facing the camera, from the top, clockwise, 0 to 100%. At 80% and more, the ring gets thicker and pulses slowly. | All bodies |
| Effort | **Ticks** on the gauge ring: 1 to 5 for low, medium, high, xhigh, max. No ticks: not known, or a numeric effort (internal builds only), which the label shows as text. | All bodies |
| Effort (second cue) | Atmosphere, on one scale for all families: low = thin calm clouds; medium = normal clouds; high = cyclones; xhigh = cyclones and lightning; max = cyclones, lightning and auroras | Planets |
| Model family | Surface type, a pattern and not color alone: Haiku = ice world; Sonnet = ocean world with continents; Opus = banded gas giant; Fable = crystal world with glowing faults; other = rocky desert | Planets |
| Model family | Terrain type: ice, pale regolith, dark basalt, glassy, rust | Moons |
| Model and version | Text in the label and the agent tree | All |
| Run time | Orbit trail: an arc behind the body, in its parent's frame, that grows with run time (30° at start, plus 10° a minute, at most 330°); age in the label | Planets, moons |
| Parent / child | Orbits | All |
| Status | forming: grows from a small glow; running: normal; waiting and idle: the body dims a little and its clouds slow; waiting-children: normal; done: the body shrinks as it falls on a fixed path to its parent, then a small flash; failed: a red burst, then a fade; stopped: a grey fade | All |

- **The sun:** radius from main tokens; gauge ring and ticks as for every body; white light,
  so family colors stay true. The header shows the main model, effort, fill %, session time
  and cost.
- **Labels** (`CSS2DRenderer`): name, model, age, fill %. Moon labels show only on hover,
  selection, or close zoom. Labels hide when they overlap a nearer label.
- **The agent tree** (a DOM panel at the side): one row for each agent, nested like the orbits,
  with model id, effort, tokens / window and %, age, status and label. Rows work with keyboard
  and touch, and a row selects its body. The camera then follows the body.
- **The key** explains the surface types, the gauge ring and the ticks.
- **Motion:** flashes are at most 3 a second. Lightning keeps one of the 3 free for the done
  and failed bursts. With `prefers-reduced-motion`, there are no
  flashes, orbits run at a quarter of the speed, and the camera does not fly.
- When `depthLimit` is 1, the key says that nested agents are off, so no moons appear.

## Physics

Free N-body physics fails here. Masses change all the time (context grows), and free orbits
then drift, cross, and eject bodies. The design uses hierarchical Kepler orbits. The laws are
real. The scales are compressed, and two places depart from physics on purpose (marked
**departure**).

Symbols: `P` is the parent's dynamical mass. `μ` is a body's dynamical mass. `a` is the
semi-major axis. `ν` is the mean motion (angular speed). `L` is the mean anomaly.

1. **Two masses.** A body's display radius comes from its tokens:
   `R = clamp(R0 · cbrt(tokens / T_ref), R_min, R_max)` (constant density). Its dynamical mass
   comes from its tokens too, but on a scale that keeps the parent much heavier:
   `μ = P · q`, `q = q_min + (q_max − q_min) · min(1, tokens / T_sat)`, with `q_min = 0.001`,
   `q_max = 0.01` and `T_sat = 1 000 000` (mass keeps growing up to a 1M context). The sun's
   dynamical mass is a constant `P_sun = 1`. So every parent is at least 100 times heavier
   than each child, at every level, and the Hill and barycenter formulas stay valid.
2. **System extent, bottom-up.** A body's system extent `X` is its radius when it has no
   moons, else the apoapsis of its outermost moon plus that moon's own extent.
3. **Slots, top-down, additive.** Children sit in start order (the first is innermost). The
   first child's periapsis is outside the parent's radius by a margin. Each next child's
   periapsis is outside the last child's apoapsis by
   `gap = X₁ + X₂ + c_H · (rH₁ + rH₂) + margin`. The Hill term uses the level's reference
   distance `A_level` in place of the body's own `a`: `rH = A_level · cbrt(μ / (3 P))`. With
   the body's own `a`, each slot multiplies the radius (about 3 times per slot), and the
   layout explodes. With `A_level`, the gaps add. A body that grows has a larger `X` and `rH`,
   so the bodies outside it move out. This is the "gravity shifts with size" behavior.
4. **Removal.** When a body ends, the bodies outside it move in, over 4 s. The order of the
   bodies that stay never changes.
5. **Kepler's third law.** `ν = sqrt(G_level (P + μ) / a³)`. The phase integrates:
   `L += ν · dt`. A change of speed never makes a body jump.
6. **Departure 1: one clock for each level.** With one `G`, a moon of a light planet orbits
   in minutes, slower than the planets. So each level has its own `G_level`, set once from a
   reference orbit: a planet at 12 units around the sun in 30 s; a moon at 2.5 units around
   a planet of `q = 0.003` in 10 s; a deeper moon at 1.2 units in 7 s. Inside one system,
   Kepler's law holds exactly: closer is faster, and a heavier parent is faster.
   **Period floor:** when the innermost child of a system would orbit faster than the floor
   (6 s for a moon, 5 s for a deeper moon), all children of that system slow by one factor,
   so the order stays.
7. **Elliptical orbits.** Each body gets an eccentricity of 0 to 0.02 and an inclination of 0
   to 4° from a hash of its id, so the layout is stable across reloads. Position comes from
   Kepler's equation, solved with Newton's method. Slot spacing uses periapsis and apoapsis,
   so orbits never cross.
8. **Barycenter, exact.** Each body's position is the subtree barycenter of its system. A
   parent moves so that `P · r_P + Σ μᵢ · r_subtree,ᵢ = 0`, with each child's subtree mass and
   barycenter computed bottom-up.
9. **Departure 2: visible wobble.** The real wobble at `q ≤ 0.01` is too small to see. The
   renderer multiplies the parent's offset by a gain `g` (about 20), and it clamps the result
   to a quarter of the gap to the first child. The simulation and its tests use `g = 1`.
10. **Smooth changes.** Radius, `μ` and `a` move to new targets with a closed-form critically
    damped spring (about 2 s), so a large `dt` is safe. `dt` is clamped to 0.1 s (a hidden tab
    pauses the loop).
11. **Spin.** Planets spin on their axes, with a tilt from the id hash. Moons are tidally
    locked: one face always points to the planet.
12. **Done.** A done body leaves Kepler motion. It follows a fixed spiral to its parent in 3 s,
    shrinks to zero, and lifts out of the orbit plane by more than the inner bodies' extents
    and inclination, so it crosses no orbit. A body whose row goes away with no ended status
    also leaves this way. A failed or stopped body fades where it is.
13. A speed control in the page scales simulation time.

Constants (`R0`, `R_min`, `R_max`, `T_ref`, `ε`, `q_min`, `c_H`, margins, `a_ref`) live in one
file. The plan gives starting values and one worked example with 1 sun, 6 planets and 8 moons.

Unit tests prove:
- `ν² a³ / (P + μ) = G` for each body before the period floor.
- No two orbits in one system overlap (apoapsis of one < periapsis of the next, with
  extents), for random sets of up to 20 bodies, including the largest `e`, a moon heavier in
  tokens than its planet, and a new body with 0 tokens.
- The system barycenter is at the origin with `g = 1`, including a planet with a heavy moon.
- No position jumps when a mass changes or when `dt` is large.
- No change of order when data changes without a new or ended body.
- An inner body's removal moves the outer bodies in, smoothly.
- An orphan attaches to its nearest ancestor; a resumed body comes back.

## Rendering

- three.js (a pinned version) with `WebGLRenderer`, ACES tone mapping, and an
  `EffectComposer` with `UnrealBloomPass` and `OutputPass`. Bloom uses a threshold (1.2) that
  only the sun and the short done and failed bursts pass. Check tone mapping and anti-aliasing with the composer on.
- **The sun:** granulation (animated 3D noise), limb darkening, a corona sprite and flares.
- **Planets:** one planet shader with parameters (family presets), compiled at load. The base
  surface is baked once to a cube render target for each planet. A separate cloud sphere uses
  live noise (domain warp, cyclone swirls, lightning on the night side). An atmosphere rim
  (Fresnel glow). Day and night lighting with a soft terminator.
- **Moons:** one moon shader with terrain presets, baked once to a cube render target: crater
  field (cellular noise: rim, bowl, rays on young craters), rilles as narrow noise lines, and
  bump lighting from the height field, which gives hard shadows at the terminator.
- **Eclipses:** analytic sphere shadows in the shaders, with umbra and penumbra from the sun's
  finite size. The occluders of a body are its children and its parent when the parent is not
  the sun, up to 4. So a moon shadows its planet, and a planet shadows its moon.
- **Background:** a procedural starfield and a faint nebula, baked once.
- GLSL noise: a vendored 3D simplex and cellular noise file (MIT), with credit.
- Detail by screen size: fewer noise octaves for a small body on screen. Pixel ratio at most
  2, lowered when frames are late.
- `OrbitControls`. The camera fits all bodies until the user moves it.
- The page states: connecting, live, stale (no snapshot for 15 s; the plugin sends one at
  least every 5 s), disconnected, new session. SSE comments only keep the connection open;
  the page cannot see them.

## Testing and checks

- `vitest` for `web/src/sim/` and the page.
- `claude plugin test` for the plugin's hooks and its pure mapping functions, and
  `claude plugin validate`.
- `tsc --noEmit` for the page and the plugin.
- A bridge test (Node's test runner): pairing, Host and Origin checks, the socket write path,
  the body limit, last snapshot on connect, and exit after 30 s.
- A smoke script: starts the bridge, opens the page in headless Chromium (Playwright) in demo
  mode with a fixed seed and clock, takes a screenshot, and fails on any console error (for
  example, a shader compile error). A person looks at the screenshot.
- A frame-time check on a real GPU: the 20-body overview and the close-up, at 16.7 ms or less.

## Build order

1. **End-to-end spike of the bridge path** (most API risk): `/orrery` starts the bridge, the
   plugin posts a real snapshot over the socket, the page pairs and prints the JSON.
2. `sim/` with its tests.
3. Rendering in demo mode: sun, planets, moons, gauge rings, labels, agent tree.
4. Live data through the bridge, with the full mapping rules.
5. README with screenshots; build and commit `web/dist`.

## Later

- Frames in the terminal pane: a headless page writes RGBA frames to a file, and the pane
  swaps a keyed `Image` (Ghostty and kitty).
- Seats (command-line tools of other vendors) as comets on eccentric orbits.
- A transit-map history view.
- Windows and the desktop app.

## Calls made by the author (open to change)

- Name: Agent Orrery; folder `agent-orrery`; MIT license.
- A browser page, not the pane, for version 1.
- Hierarchical Kepler orbits with separate display and dynamical masses, not free N-body.
- Three departures from physics: one clock for each level, a period floor, and a visible
  wobble gain.
- Size from tokens; fill and effort on a gauge ring for every body; family as surface type;
  effort also as weather on planets.
- Server-Sent Events, a Unix socket for writes, and one-time pairing for the page.
- The bridge starts on `/orrery`, not at session start.

## Review record

A design review and a plan review on 2026-11-27 drove revisions 2 and 3. The main changes: separate display
and dynamical masses (the Hill spacing had no solution with token masses), corrected tests,
the period floor, apsis spacing, the bridge life cycle and package layout, the socket write
path and pairing, the full status mapping, one channel for each reading, and the frame-time
plan.
