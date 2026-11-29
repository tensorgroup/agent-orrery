# Agent Orrery

A Claude Code plugin. It shows the agents of your session as a live 3D solar system in a
browser tab. An orrery is a model of a solar system.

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

Node 22 or later must be on your `PATH`. The plugin uses Node for its local bridge.
Version 1 supports macOS and Linux. It supports the Claude Code CLI only.
On Linux, `/orrery` opens the browser with `setsid -f` when that works. Without
`setsid -f` (for example with BusyBox), the browser may close when Claude Code reloads the
plugin.

## Update

Run this command:

```
claude plugin update agent-orrery@agent-orrery
```

Then start a new session, or run `/reload-plugins` in an open one.

Version 0.2.0 no longer installs npm packages into the plugin cache. If the folder
`~/.claude/plugins/cache/agent-orrery/agent-orrery/0.1.0` is still there after you restart
Claude Code, you can delete it.

## Commands

| Command | What it does |
| --- | --- |
| `/orrery` | Starts the bridge if it is not running. Opens the page in your browser. Prints the address. |
| `/orrery demo` | Opens the page in demo mode. Demo mode shows made-up agents. Use it for screenshots. |

If the browser does not open, the command prints the address. Open it by hand.

## How to read the picture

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
`/orrery`. It serves the page on `127.0.0.1` only.

- The plugin sends snapshots to the bridge over a Unix socket. The socket is in a private
  folder (mode 0700). Only your user can write to it. The TCP port has no write path.
- The secret goes to the bridge on standard input, never on a command line.
- The page URL has a one-time pairing code in the fragment (`#pair=...`). The fragment never
  goes to a server. The code works once and for 60 seconds. The page then removes the
  fragment and keeps a read ticket in `sessionStorage`.
- On Linux, the bridge accepts pairing only from a socket that your user owns. It reads the
  owner of each connection from `/proc/net/tcp`. So `/orrery` opens the URL with the code
  directly, and snap and Flatpak browsers work. The code is then on a command line, where
  other users can read it. A forwarder that you run, and that other users can reach, defeats
  the check: they can pair through it. A forwarder is any program that connects to the
  bridge for a client, with no login. Examples are `socat`, `ssh -L`, mitmproxy, Burp, and a
  local SOCKS or HTTP proxy.
- A pair through such a forwarder gives the other user a read ticket. With the ticket, they
  see the agent stream: names, labels, models, tokens and cost. The ticket works until the
  bridge gets a new secret. A new `/orrery` does not end it. `/clear` and a plugin reload
  keep the secret. The bridge gets a new secret when you start Claude Code again. It also
  gets one when its port is taken and it moves to a new port. If the page says "not paired"
  right after `/orrery`, stop the forwarder. Then exit Claude Code and start it again.
- On macOS, on WSL, and on Linux without a readable `/proc/net/tcp`, the pairing code never
  goes on a command line. (On WSL a Windows browser connects through a relay that runs as
  root, so the same-user check is off there.) `/orrery` writes a small redirect file (mode 0600) in the private socket
  folder and opens that file. The plugin deletes the file after 30 seconds, and when the
  bridge stops.
- `/orrery demo` makes no pairing code.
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
