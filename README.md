# Agent Orrery

A Claude Code plugin. It shows the agents of your session as a live solar system: in a pane
beside the chat, drawn in text cells, or in 3D in a browser tab. An orrery is a model of a
solar system.

- The main agent is the sun.
- A subagent of the main agent is a planet. It orbits the sun.
- A subagent of a subagent is a moon. It orbits its planet.

You see at a glance which agents run, which agent started which, how full each context is,
how long each agent has run, and which model and effort each agent uses. Exact numbers are
one hover, one tap or one key press away.

![Agent Orrery in demo mode](docs/screenshot.png)

The picture comes from demo mode. The agents and costs in it are made up.

## Install

Type these two lines at the prompt of a Claude Code session in a terminal:

```
/plugin marketplace add tensorgroup/agent-orrery
/plugin install agent-orrery@agent-orrery
```

The plugin is active at once. If the install asks for it, run `/reload-plugins`.

You can also install from a shell with `claude plugin install agent-orrery@agent-orrery`.
Then start a new session, or run `/reload-plugins` in an open one.

The browser view needs Node 22 or later on your `PATH`, for its local bridge. The terminal
pane needs nothing more.
Version 1 supports macOS and Linux. It supports the Claude Code CLI only.
On Linux, `/orrery-in-browser` opens the browser with `setsid -f` when that works. Without
`setsid -f` (for example with BusyBox), the browser may close when Claude Code reloads the
plugin.

## Update

Run this command:

```
claude plugin update agent-orrery@agent-orrery
```

Then start a new session, or run `/reload-plugins` in an open one.

Version 0.3.0 changes the commands. `/orrery` now opens the terminal pane. The browser view
moved to `/orrery-in-browser`. The pane opens by itself at the start of each session; type
`/orrery auto off` to stop that.

Version 0.2.0 no longer installs npm packages into the plugin cache. If the folder
`~/.claude/plugins/cache/agent-orrery/agent-orrery/0.1.0` is still there after you restart
Claude Code, you can delete it.

## Commands

| Command | What it does |
| --- | --- |
| `/orrery` | Opens the orrery in a pane beside the chat. |
| `/orrery demo` | Opens the pane with made-up demo agents. |
| `/orrery auto off` | The pane no longer opens by itself. It opens only when you type `/orrery`. |
| `/orrery auto on` | The pane opens at the start of each session, and the other agent visualizers do not. |
| `/orrery-in-browser` | Starts the bridge if it is not running. Opens the 3D page in your browser. Prints the address. |
| `/orrery-in-browser demo` | Opens the 3D page in demo mode. Use it for screenshots. |

If the browser does not open, the command prints the address. Open it by hand.

## The terminal pane

In a terminal that can show images (kitty, Ghostty, or iTerm2 3.5 and later), the pane draws
the orrery as a real picture, up to 6 by 12 pixels in each cell, about 12 frames a second. The
frames go to the terminal as compressed PNG, at most 3 MB a second. The pane first draws the
picture with text blocks and checks with a one-pixel image whether the terminal shows images;
if it does not, the picture stays as text blocks. In tmux, turn on `allow-passthrough` and
`focus-events` to get the image; the pane shows a hint when tmux holds images back. If the
picture is blank, turn off the `/config` row "Image picture".

Everywhere else the pane draws colored quadrant-block cells (`▚`, 2 by 2 pixels in each cell),
about 12 frames a second. If your terminal font shows gaps or seams in the picture, turn on the
`/config` row "Half-block pixels" to use half blocks (`▀`, 1 by 2 pixels) instead. Both kinds
of picture are drawn at a higher size, then scaled down, so edges are smooth. The text blocks
need no browser and no image support, so the pane works over SSH and in tmux. Under the picture
(or beside it, in a wide pane) a list shows each agent's model, effort, context fill, tokens,
run time and status, under a row of column names. The list redraws once a second. The pane runs
at half the speed of the browser view, so the labels are easier to read.

- **Surfaces.** Planets show the model family: Haiku is an ice world, Sonnet an ocean world,
  Opus a gas giant with rings, Fable a crystal world, other models a rocky world. Moons are
  cratered, in the family tint. Each body has its name next to it.
- **Status.** A new body grows out of a glow. A waiting or idle body dims. A done body glows
  gold and falls to its parent. A failed body turns red and bursts. A stopped body turns grey.
- **Context.** At 80% full or more, a red halo pulses around the body.
- **Effort.** Ticks in the list, 1 to 5. xhigh and max planets have lightning; max planets
  have auroras.
- **Run time.** A trail behind each body grows with its run time.
- **Colors.** The pane uses 24-bit color. In tmux, add `set -as terminal-features ',*:RGB'`
  (or a `Tc` terminal override) to pass it on. Without it, the colors are coarser. When you
  type `/orrery` with `NO_COLOR` set, the pane shows the list only. A pane that opens by
  itself at session start cannot see `NO_COLOR`, so it draws the picture.
- **Narrow terminals.** In a terminal with no room for a pane, Claude Code holds it until
  there is room.

### One agent visualizer at a time

Agent Orrery is an *agent visualizer*: a plugin that shows the session's agents in a pane.
Other plugins of this kind follow the same rule, so only one pane of this kind shows:

- **Start of a session.** Only one agent visualizer opens by itself. The first session after
  you install Agent Orrery turns auto-open off in the other agent visualizers, and a toast
  names them. `/orrery auto off` undoes it. The setting is the `/config` row "Open at session
  start".
- **Safety.** When another agent visualizer opens its pane, the orrery pane closes, and a
  toast says so. `/orrery` opens it again.
- **For authors.** A plugin is an agent visualizer when its `plugin.json` has the keyword
  `agent-visualizer` and the `userConfig` booleans `agentVisualizerAutoOpen` (default true)
  and `agentVisualizerClaimed` (default false). Each time it opens its view, it writes its own
  `$.state` key `agentVisualizer` with the shape `agent-visualizer-1` and the value
  `{ title, command, openedAt, isAuto }`. It closes its view when another plugin writes that
  key with a later `openedAt`. A plugin that claims at install also writes its own
  `agentVisualizerClaim` key. `plugin/hooks/agent-visualizer.ts` holds the whole rule. Copy it
  into your plugin.

The 3D page in the browser is not a pane, so it does not take part.

## How to read the 3D picture

Each channel shows one reading.

| Data | What you see | On |
| --- | --- | --- |
| Context tokens | Body size | Sun, planets, moons |
| Context fill (tokens divided by window) | A gauge ring. It starts at the top and runs clockwise. At 80% or more, the ring gets thicker and pulses slowly. | All bodies |
| Effort | Ticks on the ring: 1 to 5 for low, medium, high, xhigh, max. No ticks means the effort is not known. | All bodies |
| Effort (second cue) | Weather: thin clouds (low), normal clouds (medium), cyclones (high), cyclones and lightning (xhigh), plus auroras (max) | Planets |
| Model family | Surface type: Haiku is an ice world. Sonnet is an ocean world. Opus is a gas giant. Fable is a crystal world. Other models are rocky worlds. | Planets |
| Model family | Terrain: ice, pale regolith, dark basalt, glass, rust | Moons |
| Run time | An orbit trail behind the body. It grows with the run time. | Planets, moons |
| Parent and child | Orbits | All bodies |
| Status | A forming body grows from a glow. A waiting or idle body dims. A done body shrinks and falls to its parent. A failed body bursts red and fades. A stopped body fades grey. | All bodies |

The page also has a side panel with an agent tree. A row shows the model, effort, tokens,
age, status and label of one agent. Click a row to make the camera follow that body.

Orbits follow Kepler's laws. A closer body orbits faster. A heavier parent makes its bodies
orbit faster. When a body grows, the bodies outside it move out. Planets spin. Moons always
show the same face to their planet. The scales are compressed so that orbits never cross.

With `prefers-reduced-motion`, the page shows no flashes, runs orbits at a quarter of the
speed, and does not fly the camera.

### Depth limit

Claude Code limits how deep agents can nest. The limit comes from the environment variable
`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`. When the limit is 1, no agent can start another
agent. The orrery then shows planets only, and the key says that nested agents are off.

## Privacy and security

Nothing leaves your machine. The page loads nothing from a CDN. three.js is in the bundle.
All surfaces are drawn by shaders, so the plugin uses no images from the network.

The bridge is a small Node program with no dependencies. The plugin starts it on the first
`/orrery-in-browser`. It serves the page on `127.0.0.1` only.

- The plugin sends snapshots to the bridge over a Unix socket. The socket is in a private
  folder (mode 0700). Only your user can write to it. The TCP port has no write path.
- The secret goes to the bridge on standard input, never on a command line.
- The page URL has a one-time pairing code in the fragment (`#pair=...`). The fragment never
  goes to a server. The code works once and for 60 seconds. The page then removes the
  fragment and keeps a read ticket in `sessionStorage`.
- On Linux, the bridge accepts pairing only from a socket that your user owns. It reads the
  owner of each connection from `/proc/net/tcp`. So `/orrery-in-browser` opens the URL with the code
  directly, and snap and Flatpak browsers work. The code is then on a command line, where
  other users can read it. A forwarder that you run, and that other users can reach, defeats
  the check: they can pair through it. A forwarder is any program that connects to the
  bridge for a client, with no login. Examples are `socat`, `ssh -L`, mitmproxy, Burp, and a
  local SOCKS or HTTP proxy.
- A pair through such a forwarder gives the other user a read ticket. With the ticket, they
  see the agent stream: names, labels, models, tokens and cost. The ticket works until the
  bridge gets a new secret. A new `/orrery-in-browser` does not end it. `/clear` and a plugin reload
  keep the secret. The bridge gets a new secret when you start Claude Code again. It also
  gets one when its port is taken and it moves to a new port. If the page says "not paired"
  right after `/orrery-in-browser`, stop the forwarder. Then exit Claude Code and start it again.
- On macOS, on WSL, and on Linux without a readable `/proc/net/tcp`, the pairing code never
  goes on a command line. (On WSL a Windows browser connects through a relay that runs as
  root, so the same-user check is off there.) `/orrery-in-browser` writes a small redirect file (mode 0600) in the private socket
  folder and opens that file. The plugin deletes the file after 30 seconds, and when the
  bridge stops.
- `/orrery-in-browser demo` makes no pairing code.
- The bridge checks the `Host` header of each request. It refuses a foreign `Origin`. It sends
  no CORS headers.
- The bridge sends a strict Content Security Policy (`default-src 'self'`,
  `frame-ancestors 'none'`).
- The page writes agent names and labels with `textContent` only.
- The bridge exits when no snapshot arrives for 30 seconds, or when Claude Code exits.

Other plugins that you install run with your rights. They are outside this threat model.

## Development

```sh
npm install
npm run dev          # Vite dev server for the page
npm test             # unit tests, bridge tests, plugin tests
npm run typecheck
npm run build        # builds plugin/web/dist
npm run smoke        # builds, then checks the bridge path and the demo look in headless Chromium
npm run frametime    # frame times in a headed browser (a window opens briefly)
```

`plugin/web/dist/` is committed, so a marketplace install works without a build. Run
`npm run build` before each release.

To try the plugin from your working copy, run `claude --plugin-dir ./plugin`.

The tests live in `web/test`, `tests/` and `plugin/tests`.

The page accepts these URL parameters:

- `?demo=1`: made-up agents, no bridge data.
- `seed=<n>`: the demo seed.
- `clock=fixed`: the page clock moves only with frames.
- `t=<s>`: run the demo ahead by this many seconds.
- `load=<n>`: a fixture with `n` bodies, for frame-time checks.

In demo mode and with `load=`, the page sets a read-only debug object, `window.__orrery`. The
smoke and frame-time scripts use it. The page never sets it in live mode.

`npm run smoke` needs the Chromium that Playwright installs (`npx playwright install
chromium`). `npm run frametime` also accepts an installed Google Chrome.

## Credits

The GLSL noise in `web/src/render/glsl/noise.glsl` comes from
[webgl-noise](https://github.com/stegu/webgl-noise). It is MIT licensed. The authors are
Ian McEwan, Ashima Arts (simplex noise) and Stefan Gustavson (cellular noise).

## See also

- [Capybara Onsen](https://github.com/tensorgroup/capybara-onsen) shows your agents as capybaras in a hot spring.
- [Balancewheel](https://github.com/tensorgroup/balancewheel) lets one coding agent ask other vendors' agents for read-only reviews, and it logs the results.
- [OpenEscapement](https://github.com/tensorgroup/openescapement) puts your organization's AI rules into the files that coding agents read.
- [Tensor Group](https://tensor.group) makes these tools.

## License

MIT. See [LICENSE](LICENSE).
