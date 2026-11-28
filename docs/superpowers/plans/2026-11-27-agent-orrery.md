# Agent Orrery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Claude Code plugin that shows the session's agents as a live 3D orrery in a browser tab: the main agent is the sun, subagents are planets, nested subagents are moons.

**Architecture:** The repository root is the plugin. The plugin module maps engine data to a versioned Snapshot and POSTs it over a per-instance Unix socket to a dependency-free Node bridge. The bridge serves the built page on `127.0.0.1` and streams snapshots with Server-Sent Events after a one-time pairing. The page runs a pure TypeScript Kepler simulation and draws it with three.js and procedural shaders.

**Tech Stack:** TypeScript 7 (`7.0.2`), Node 22 (bridge, `node:test`), Vite 8 (`8.4.0`), three.js (exact pin, `three/addons`), vitest + jsdom (page tests), the `claude-code/testing` harness (plugin tests), Playwright (smoke and frame-time scripts).

**Spec:** `docs/superpowers/specs/2026-11-27-agent-orrery-design.md` (revision 3). Read it before each task. This plan names files, interfaces, values and tests. The spec gives the reasons.

## Global Constraints

- Node 22 or later. macOS and Linux only. CLI sessions only.
- Nothing leaves the machine: no CDN, no remote fonts, no textures. All listeners bind `127.0.0.1` or a Unix socket.
- The bridge has no npm dependencies (Node built-ins only).
- three.js and `@types/three` are exact pins (no `^`). GLSL noise is vendored in `web/src/render/glsl/noise.glsl` with its MIT credit. GLSL files load with Vite `?raw` imports (`web/tsconfig.json` has `"types": ["vite/client"]`).
- All agent text in the page goes through `textContent`. Never `innerHTML` with data.
- Prose (README, comments, UI text) follows ASD-STE100 style: short sentences, active voice.
- No reference to any private review tooling or personal setup in tracked files.
- **Test files:** `tests/*.test.ts` are plugin tests for `claude plugin test` and import only `claude-code/testing` and plugin files. Page tests are `web/test/**/*.spec.ts` for vitest. Bridge tests are `bridge/test/*.test.mjs` for `node --test` (pass the glob, not the folder: the folder form fails on Node 22).
- `.gitignore` lists `web/dist/` until Task 12.
- Snapshot contract version `1`. Status values: `forming | running | waiting | waiting-children | idle | done | failed | stopped`.
- Timings: poll 1 s; keep-alive snapshot 5 s; ended agent dropped 10 s after `endedAt`; pairing code life 60 s; bridge idle exit 30 s; `CLAUDE_PID` check 5 s; saved-port retry 3 s; page "stale" after 15 s without a snapshot; done spiral 3 s; ready-line wait 5 s.

## Review Focus

1. **The plugin reloads while a page is open.** Expected: the page shows "disconnected" for a moment, then reconnects to the same port with the same ticket, with no new `/orrery`. Tests: Task 1 `retries a busy saved port for 3 s`, Task 3 `restarts the bridge and the poll on reload with the saved port and secret`.
2. **Two Claude Code sessions run the plugin at once.** Expected: each session has its own bridge and page; agents do not mix. Tests: Task 1 `two bridges with different sockets do not touch each other`, Task 3 `socket name is per instance`.
3. **An agent ends and then resumes under the same id** (SendMessage). Expected: the body starts its done spiral, then comes back at its slot. Tests: Task 2 `clears endedAt when an ended agent runs again`, Task 6 `a resumed body comes back`.
4. **A sub-subagent has more tokens than its parent planet.** Expected: the moon orbits outside the planet's surface with no overlap, and the planet stays heavier in the physics. Test: Task 6 `moon heavier in tokens than its planet still fits`.
5. **An agent label holds HTML.** Expected: literal text, no element. Test: Task 4 `renders markup in labels as text`.

---

## File structure

```
.claude-plugin/plugin.json            manifest (name agent-orrery, types ./types/index.d.ts)
.claude-plugin/marketplace.json       Task 12
hooks/hooks.json                      { "modules": ["./register.ts"] }
hooks/register.ts                     plugin wiring (Task 3)
hooks/snapshot.ts                     pure mapping engine data → Snapshot (Task 2)
hooks/lines.ts                        LineBuffer for spawn output (Task 3)
types/index.d.ts                      PluginState contract (Task 3)
tsconfig.json                         root, for hooks/ + contract/ + types/ (Task 0)
contract/snapshot.ts                  Snapshot types and two helpers (Task 1)
bridge/server.mjs, auth.mjs, guard.mjs, static.mjs   (Task 1)
bridge/test/*.test.mjs                (Task 1)
tests/*.test.ts                       plugin tests (Tasks 2, 3)
web/index.html, web/vite.config.ts, web/tsconfig.json, web/public/favicon.svg
web/src/main.ts                       page entry (Task 4; grows in 8, 11)
web/src/data/{live,demo}.ts           (Tasks 4, 7)
web/src/ui/{tree,header,key,format,motion,controls}.ts   (Tasks 4, 11)
web/src/sim/{constants,hash,kepler,spring,mass,layout,system}.ts   (Tasks 5, 6)
web/src/render/*.ts, web/src/render/glsl/*.glsl   (Tasks 8–11)
web/test/**/*.spec.ts                 (Tasks 4–11)
scripts/{smoke,frametime}.mjs         (Task 12)
```

Root `package.json` scripts: `test` = `vitest run && node --test "bridge/test/*.test.mjs" && claude plugin test .`; `typecheck` = `tsc -p . && tsc -p web`; `build` = `vite build web`; `dev` = `vite web`; `smoke`, `frametime` = the scripts.

---

### Task 0: Host spike

Proves the riskiest API path on the real host before anything is built on fakes. Throwaway code, except `tsconfig.json`.

**Files:** Create `.claude-plugin/plugin.json`, `hooks/hooks.json`, `hooks/register.ts` (spike), `bridge/server.mjs` (spike, about 30 lines), root `tsconfig.json`, `.gitignore`.

- [ ] **Step 1:** Spike `register.ts`: register `/orrery` (`isTerminalOnly: true`). Its `command.run` starts `node <$.plugin.root>/bridge/server.mjs` with `$.process.spawn` (`cwd: $.plugin.root`, `input: '{"secret":"x"}\n'`, `env: await $.process.hookEnv()`) and drains the stream in a detached async task. The spike server listens on a socket under `<CLAUDE_PLUGIN_DATA>/run/` and on `127.0.0.1:0`, prints `{"port","socket"}`, and logs each POST body. The command POSTs `{"hello":1}` with `$.http.fetch('http://bridge/snapshot', { method: 'POST', body, socketPath })` and returns `{ text: url, isTextDisplayOnly: true }`.
- [ ] **Step 2:** Run `claude --plugin-dir .`, then `/orrery`. Expected: the URL prints; `curl <url>` answers; the server log shows `{"hello":1}`; `.claude-plugin/types/` now exists.
- [ ] **Step 3:** Edit `register.ts` once to force a reload. Expected: the old child exits; `session.start` fires; a new spawn can bind the same port within 3 s (record how long). Record in a note in the commit body: hookEnv values seen, the reload timing, whether `claude plugin test` scans `web/` and `node_modules/`.
- [ ] **Step 4:** Write root `tsconfig.json` as the header of `.claude-plugin/types/claude-code/index.d.ts` says, with `include` of `hooks`, `contract`, `types`. Run `npx tsc -p .`. Expected: no errors.
- [ ] **Step 5:** If any expectation fails, stop and report: the architecture depends on it. Else delete the spike bodies (keep manifest, hooks.json, tsconfig, .gitignore) and commit `chore: host spike for spawn, socket fetch and reload`.

### Task 1: Scaffold and the bridge

**Files:**
- Create: `package.json`, `LICENSE` (MIT, Tensor Group), `vitest.config.ts` (include `web/test/**/*.spec.ts`), `contract/snapshot.ts`, `bridge/server.mjs`, `bridge/auth.mjs`, `bridge/guard.mjs`, `bridge/static.mjs`
- Test: `bridge/test/auth.test.mjs`, `bridge/test/guard.test.mjs`, `bridge/test/server.test.mjs` (use `node:http` with `socketPath` and explicit `Host`; `fetch` cannot set either)

**Interfaces:**
- `contract/snapshot.ts`: `Status`, `AgentRow`, `Snapshot` as the spec's contract; `SNAPSHOT_VERSION = 1`; `emptySession(t: number): Snapshot` (no agents; the page treats `agents.length === 0` as "new session").
- `auth.mjs`: `createAuth({ secret: string, now?: () => number }) → { newPairCode(): string, redeem(code: string): string | null, checkTicket(ticket: string): boolean }`. Codes: 32 random bytes base64url, single use, 60 s life, at most 16 live (oldest dropped); lookup compares with `timingSafeEqual` over all live codes. Ticket: `<nonce>.<hex HMAC-SHA256(secret, nonce)>`, nonce 16 random bytes; `checkTicket` recomputes and compares in constant time.
- `guard.mjs`: `checkHost(host: string | undefined, port: number): boolean` (`127.0.0.1:<port>` or `localhost:<port>`); `checkOrigin(origin: string | undefined, host: string): boolean` (absent → true; else must equal `http://<host>`); `SECURITY_HEADERS` (CSP `default-src 'self'; connect-src 'self'; script-src 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`); `readBody(req, limit = 262144): Promise<string>` (counts bytes, aborts at the limit with `code 413`).
- `static.mjs`: `loadStatic(dir: string): Map<string, { type: string, body: Buffer }>`; `.js` → `text/javascript`, `.css`, `.html`, `.svg`; `/` → `index.html`. The server strips the query before lookup.
- Bridge CLI: `node bridge/server.mjs --socket <path> [--port <n>] [--dist <dir>] [--parent-pid <pid>]`. It reads one JSON line `{"secret":"<hex>"}` from stdin first. It refuses to start unless the socket's folder is a real directory (`lstat`, not a link), owned by the current uid, with mode 0700. Before listen, it removes a socket file only if `lstat` says socket and a connect gets `ECONNREFUSED`. Socket file mode 0600. With `--port`, it retries `EADDRINUSE` every 100 ms for 3 s, then takes port 0 and prints `"rotated": true`. Ready line on stdout: `{"port":<n>,"socket":"<path>","rotated":<bool>}`.
- Routes. Socket: `POST /snapshot` (JSON body, parsed and re-serialized; invalid → 400), `POST /pair-code` → `{"code":"…"}`. TCP: `GET /` and static files, `GET /favicon.ico` → 204, `POST /pair` with JSON `{"code"}` → `{"ticket"}` or 403, `GET /events?t=<ticket>` → SSE: `retry: 1000`, then the last snapshot at once as `event: snapshot`, then each new one; a `: keep` comment every 15 s keeps TCP open. Any other TCP method or path → 404. Bad Host → 421; foreign Origin → 403; bad ticket → 401.
- Exit: 30 s after the last snapshot (`ORRERY_IDLE_MS`, test only), when `--parent-pid` is gone (`ORRERY_PID_CHECK_MS`, test only), and on SIGTERM. On exit it unlinks its socket only if the inode is still its own.

- [ ] **Step 1:** Write `package.json` (`"type": "module"`, `"engines": {"node": ">=22"}`, scripts above, devDependencies `typescript`, `vitest`, `jsdom`, `vite`, `three`, `@types/three`, `playwright`). Run `npm install`. Expected: exit 0.
- [ ] **Step 2:** Write `contract/snapshot.ts`.
- [ ] **Step 3: Write failing tests.** `auth.test.mjs`: `a pair code redeems once`; `a pair code expires after 60 s`; `at most 16 codes live`; `a ticket survives a restart with the same secret`; `a ticket fails with another secret`; `two pairings give different tickets`; `codes and nonces have 128 bits or more`. `guard.test.mjs`: `checkHost` true for `127.0.0.1:4100`, `localhost:4100`; false for `evil.com:4100`, `127.0.0.1:4101`, `undefined`. `checkOrigin` true for absent and for `http://127.0.0.1:4100` with that host; false for `http://localhost:4100` with host `127.0.0.1:4100`, `http://evil.com`, `null`. Exact header values. `readBody rejects over 256 KB with code 413`.
- [ ] **Step 4: Run** `node --test "bridge/test/*.test.mjs"`. Expected: FAIL. **Step 5:** implement `auth.mjs`, `guard.mjs`, `static.mjs`.
- [ ] **Step 6: Write failing tests** in `server.test.mjs` (spawn the CLI with a fixture dist, secret on stdin, temp folder 0700): `prints its ready line`; `refuses a folder that is not 0700`; `refuses a folder that is a link`; `socket file has mode 0600`; `serves index.html with the security headers and .js as text/javascript`; `ignores the query on static paths`; `answers 204 for favicon.ico`; `refuses a bad Host with 421`; `refuses a foreign Origin with 403`; `has no write path on TCP` (`POST /snapshot` and `POST /pair-code` over TCP → 404); `rejects a body over 256 KB with 413 and bad JSON with 400`; `pairs and streams`; `sends the last snapshot on connect`; `refuses events without a valid ticket with 401`; `retries a busy saved port for 3 s` (hold the port 1 s, then free it: same port, `rotated: false`); `takes a new port after 3 s` (`rotated: true`); `two bridges with different sockets do not touch each other`; `does not remove a live socket`; `exits after the idle time`; `exits when the parent pid is gone`; `unlinks only its own socket at exit`.
- [ ] **Step 7: Run** the tests. Expected: FAIL. **Step 8:** implement `server.mjs`.
- [ ] **Step 9: Run** `node --test "bridge/test/*.test.mjs"`. Expected: PASS.
- [ ] **Step 10: Commit** `feat: bridge with socket writes, one-time pairing and SSE`.

### Task 2: Snapshot mapping (pure)

**Files:** Create `hooks/snapshot.ts`. Test: `tests/snapshot.test.ts` (`claude-code/testing` harness, as `capybara-onsen/tests/motion.test.ts`).

**Interfaces:**
- Consumes: `contract/snapshot.ts`.
- Produces (no `$`, no imports from `claude-code` at run time):
  ```ts
  type EngineAgent = { id: string; parentId?: string; name?: string; description: string; type: string; label: string;
    model?: string; effort?: string | number; tokenCount: number; contextWindowSize?: number; startTime: number;
    status: 'pending'|'running'|'waiting'|'idle'|'completed'|'failed'|'killed'; lastRequest?: { model?: string; effort?: string | number } }
  type MainInput = { model: string | null; effort: string | number | null; tokens: number | null; window: number | null; startedAt: number; costUsd: number | null }
  type Tracker = { endedAt: Record<string, number>; mainTokens: number | null; parentOf: Record<string, string | null>; lastRows: Record<string, AgentRow> }
  function emptyTracker(): Tracker
  function buildSnapshot(main: MainInput, agents: EngineAgent[], depthLimit: number | null, tracker: Tracker, now: number): { snapshot: Snapshot; tracker: Tracker }
  function mapStatus(a: EngineAgent, all: EngineAgent[]): Status
  function sameContent(a: Snapshot | null, b: Snapshot): boolean
  function oneLine(text: string, max: number): string
  ```
- Rules: main row `id 'main'`, `name 'main'`, `label ''`, `status 'running'`, `start = startedAt || now`. `waiting` gives `waiting-children` when any descendant runs (not only a child). `name = name || description || type`, trimmed, max 40. `label` one line, max 80 with `…`. `tracker.parentOf` keeps every id → parent seen (at most 500 entries, oldest dropped), so an orphan finds its nearest listed ancestor even after its parent left the list; else it attaches to `main`. `tracker.lastRows` keeps a row with `endedAt` for 10 s after the engine drops it, so the page still sees `done`. Numeric effort passes through as a number.

- [ ] **Step 1: Write failing tests:** `maps every engine status`; `waiting with a running grandchild is waiting-children`; `builds the main row`; `top-level agents get parentId main`; `an orphan attaches to its nearest ancestor after its parent left the list`; `an orphan with no known ancestor attaches to main`; `name falls back over empty strings`; `label is one line`; `effort and model fall back to lastRequest`; `absent window and model are null`; `sets endedAt at the first ended status and keeps it`; `keeps an ended row 10 s after the engine drops it, then drops it`; `clears endedAt when an ended agent runs again`; `holds the last main tokens when tokens are absent`; `sameContent ignores t`; `depthLimit and costUsd pass through`.
- [ ] **Step 2: Run** `claude plugin test .`. Expected: FAIL. **Step 3:** implement. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: map engine agents to the Snapshot contract`.

### Task 3: Plugin wiring

**Files:** Create `hooks/register.ts` (replaces the spike), `hooks/lines.ts`, `types/index.d.ts`. Test: `tests/lines.test.ts`, `tests/plugin.test.ts`.

**Interfaces:**
- Consumes: Task 1 CLI, routes and ready line; Task 2 all; `emptySession`.
- `hooks/lines.ts`: `class LineBuffer { push(text: string): string[] }` (complete lines only; a partial line over 64 KB is dropped).
- `types/index.d.ts` PluginState `'agent-orrery'`: `bridge: Shaped<{ wanted: boolean; id: string | null; port: number | null; socket: string | null; secret: string | null }>`, `main: Shaped<{ model: string | null; effort: string | number | null }>`.
- Behavior:
  - `/orrery` registered at `session.start` with `isTerminalOnly: true`. It runs `$.process.run(['node', '--version'])` inside `try`; a rejection or a version below 22 prints `Agent Orrery needs Node 22 or later on PATH.` It calls `ensureBridge()`. It gets a code (`POST /pair-code` over the socket), builds `http://127.0.0.1:<port>/#pair=<code>` (`/orrery demo`: `/?demo=1#pair=<code>`), starts the opener with `$.process.spawn` and does not await it (`open` when `$.session.machine()` reports Darwin, else `xdg-open`), and returns `{ text, isTextDisplayOnly: true }` with the URL and the line `If no tab opened, open this URL.`
  - `ensureBridge()`: one shared promise, so overlapping calls start one bridge. Instance id: 8 random hex characters, kept in `bridge.id`. Socket folder `<CLAUDE_PLUGIN_DATA>/run` made with `$.process.run(['mkdir','-p',dir])` then `['chmod','700',dir]`; socket `<dir>/<id>.sock`; if that is over 100 bytes, `mktemp -d` (0700). Secret: 32 random bytes hex, kept in `bridge.secret`; new on first start and after a `rotated: true` ready line. Spawn argv `['node', `${$.plugin.root}/bridge/server.mjs`, '--socket', sock, '--dist', `${$.plugin.root}/web/dist`, '--parent-pid', env.CLAUDE_PID, ...(port ? ['--port', String(port)] : [])]`, `cwd: $.plugin.root`, `env: await $.process.hookEnv()`, `input: JSON.stringify({ secret }) + '\n'`. A detached task drains the stream; only `stdout` pieces go to the `LineBuffer`; stderr goes to `$.ui.log(…, { to: 'debug' })`. The promise resolves on the first ready line, or rejects after 5 s or on an early exit with the stderr tail. Then it starts the poll.
  - Poll (`$.clock.every(1000)`) while the bridge is up: `$.session.usage()`, `$.agent.list()`, `$.agent.limits()`, main from `main` state with `$.session.model()` as fallback → `buildSnapshot`. POST when `!sameContent(last, next)` or 5 s passed. Publishes are serialized (one in flight). A failed POST stops the poll and marks the bridge down.
  - `session.start` with `bridge.wanted` and `isInteractive`: `ensureBridge()` with the saved id, port and secret, not awaited in the hook.
  - `turn.step`: `async function* ($, e, next) { if (e.agentId === undefined && changed) { try { await update(main…) } catch {} } return yield* next(e) }`.
  - `session.end` with reason `clear`: wait for the publish in flight, POST `emptySession(now)`, reset the tracker, `main` state and the last snapshot.

- [ ] **Step 1: Write failing tests** in `tests/lines.test.ts`: `joins a line split across two pieces`; `returns several lines from one piece`; `drops a partial line over 64 KB`. **Step 2:** run `claude plugin test .`. Expected: FAIL. **Step 3:** implement. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Write failing tests** in `tests/plugin.test.ts`. Fakes beneath the plugin: `process.run` (node version, mkdir, chmod), `process.hookEnv`, `process.spawn` (yields the ready line in two stdout pieces, one stderr piece, then stays pending), `http.fetch` (records calls), `session.usage`, `session.model`, `session.machine`, `agent.list`, `agent.limits`, `command.register`, and a generator for `turn.step`. Seed state as `{ shape, value }`. Tests: `/orrery starts the bridge with an absolute path, the plugin root as cwd, and the secret on stdin only` (no argv element holds the secret); `/orrery output is display-only and holds the URL with a pair fragment`; `/orrery is terminal-only`; `/orrery reports missing node` (run rejects); `/orrery reports a bridge that does not get ready in 5 s`; `overlapping /orrery calls start one bridge`; `socket name is per instance`; `posts snapshots over the socket only when content changed or after 5 s`; `restarts the bridge and the poll on reload with the saved port and secret`; `a rotated ready line makes a new secret`; `does not start the bridge at session start when not wanted or not interactive`; `turn.step on the main loop stores model and effort and forwards every chunk and the result`; `a subagent step changes nothing`; `clear waits for the publish in flight and sends an empty session`.
- [ ] **Step 6: Run** `claude plugin test .`. Expected: FAIL. **Step 7:** implement `register.ts`.
- [ ] **Step 8: Run** `claude plugin test . && claude plugin validate . && npx tsc -p .`. Expected: all pass.
- [ ] **Step 9: Commit** `feat: plugin starts the bridge and streams snapshots`.

### Task 4: Page shell, pairing and live data

**Files:** Create `web/index.html`, `web/vite.config.ts` (`base: './'`, `build.outDir: 'dist'`, no `root`), `web/tsconfig.json`, `web/public/favicon.svg`, `web/src/main.ts`, `web/src/style.css`, `web/src/data/live.ts`, `web/src/ui/{tree,header,format}.ts`. Test: `web/test/live.spec.ts`, `web/test/ui/tree.spec.ts`, `web/test/ui/format.spec.ts` (jsdom).

**Interfaces:**
- `live.ts`:
  ```ts
  type ConnState = 'connecting' | 'live' | 'stale' | 'disconnected' | 'unpaired' | 'new-session'
  type Source = { subscribe(onSnapshot: (s: Snapshot) => void, onState: (s: ConnState) => void): () => void }
  function readPairCode(loc: Location, hist: History): string | null
  function connectLive(opts: { fetch: typeof fetch; EventSource: typeof EventSource; storage: Storage; now: () => number; loc: Location; hist: History; setInterval: typeof setInterval }): Source
  function nextState(prev: ConnState, ev: 'open' | 'snapshot' | 'empty-session' | 'error' | 'unauthorized' | 'tick', sinceSnapshotMs: number): ConnState
  ```
  A pair code in the URL wins over a stored ticket and replaces it. No code and no ticket, or a 401 → `unpaired` (the page says `Run /orrery again.`). `stale` after 15 000 ms without a snapshot. `new-session` on an empty-session snapshot; the next normal snapshot → `live`.
- `tree.ts`: `renderTree(root: HTMLElement, s: Snapshot, selectedId: string | null, onSelect: (id: string) => void): void` — `<ul role="tree">` nested like the orbits; rows `<li role="treeitem">` keyed by `data-id` and updated in place (focus stays); arrow keys move, Enter selects. Row text: name, model label, effort, `tokens / window (pct)`, age, status, label. `textContent` only.
- `header.ts`: `renderHeader(el, s: Snapshot, conn: ConnState, now: number): void` — main model label, effort, fill %, session time, `≈ $x.xx`, connection state.
- `format.ts`: `fmtAge(ms)` (`45s`, `12m`, `2h05m`), `fmtTokens(n)` (`12.3k`, `1.2M`), `fmtPct(tokens, window)` (`—` when unknown), `modelLabel(id: string | null): string` (`claude-sonnet-5-5` → `Sonnet 5.5`; other ids as given, max 16; null → `?`), `fmtEffort(e)` (level name, a number as text, null → `—`).

- [ ] **Step 1: Write failing tests:** `readPairCode reads and removes the fragment`; `pairs once, stores the ticket, opens /events with it`; `a pair code in the URL replaces a stored ticket`; `reuses a stored ticket without pairing`; `no code and no ticket is unpaired`; `401 is unpaired`; `nextState` transitions (`connecting→live`, `live→stale` at 15 001 ms, `stale→live`, `→disconnected` on error, `disconnected→live` on snapshot, `→new-session`, `new-session→live`); `renders markup in labels as text`; `tree nests moons under planets`; `Enter on a row calls onSelect`; `a re-render keeps focus on the same row`; formatter examples above.
- [ ] **Step 2: Run** `npx vitest run web/test`. Expected: FAIL. **Step 3:** implement. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Live check.** `npm run build`, `claude --plugin-dir .`, `/orrery`, then start one Agent call in that session. Expected: the page pairs; the header shows the main model; the tree shows the agent, then its end. Record the result in the commit body.
- [ ] **Step 6: Commit** `feat: page pairs with the bridge and shows the agent tree`.

### Task 5: Simulation primitives

**Files:** Create `web/src/sim/{constants,hash,kepler,spring,mass}.ts`. Test: `web/test/sim/primitives.spec.ts`.

**Interfaces:**
- `constants.ts` exports `C` (tune values only here):
  `T_REF = 100_000`; `LEVEL_SCALE = [3.0, 1.0, 0.45, 0.3]` (sun, planet, moon, deeper; index clamps at 3); `R0 = 1.0`, `R_MIN = 0.25`, `R_MAX = 2.2` (times level scale); `T_SAT = 1_000_000`, `Q_MIN = 0.001`, `Q_MAX = 0.01`; `P_SUN = 1`; `C_H = 1`; `FIRST_MARGIN = 1.5`, `GAP_MARGIN = 0.5` (times level scale); `A_LEVEL = [0, 12, 2.5, 1.2]`; `PERIOD_REF_S = [0, 30, 10, 7]`; `P_REF = [0, 1, 0.003, 0.000009]` (reference parent mass per level); `G_LEVEL[l] = 4π² · A_LEVEL[l]³ / (P_REF[l] · PERIOD_REF_S[l]²)`; `PERIOD_FLOOR_S = [0, 0, 6, 5]`; `E_MAX = 0.02`; `INC_MAX_DEG = 4`; `SPRING_OMEGA = 3` (radius, mass), `A_OMEGA = 1.5` (orbit radius, about 4 s); `WOBBLE_GAIN = 20`; `DT_MAX = 0.1`; `DONE_SPIRAL_S = 3`; `TRAIL_START_DEG = 30`, `TRAIL_PER_MIN_DEG = 10`, `TRAIL_MAX_DEG = 330`.
- `hash.ts`: `hash01(id: string, salt: string): number` in [0,1) — FNV-1a 32-bit, then murmur3 `fmix32`, then divide by 2³²; `orbitElements(id): { e; inc; node; argPeri; phase0; tilt; spin }` (`e ≤ E_MAX`, `inc ≤ INC_MAX_DEG` in radians).
- `kepler.ts`: `solveKepler(L: number, e: number): number` (Newton, at most 8 steps, 1e-10); `orbitPosition(a, e, inc, node, argPeri, L): [x, y, z]` (y up); `meanMotion(level: number, P: number, mu: number, a: number): number` = `sqrt(G_LEVEL[level]·(P+μ)/a³)`; `systemFloorFactor(level: number, nuInnermost: number): number` (1, or the factor that slows the innermost to `PERIOD_FLOOR_S[level]`).
- `spring.ts`: `type Spring = { x: number; v: number }`; `stepSpring(s: Spring, target: number, dt: number, omega: number): Spring` — closed-form critically damped (exact for any `dt`).
- `mass.ts`: `displayRadius(tokens: number | null, level: number): number`; `massRatio(tokens: number | null): number` = `Q_MIN + (Q_MAX − Q_MIN)·min(1, tokens/T_SAT)` (null → `Q_MIN`); `hillTerm(level: number, mu: number, P: number): number` = `A_LEVEL[level]·cbrt(μ/(3P))`.

- [ ] **Step 1: Write failing tests:** `hash is stable and in range`; `hash spreads neighbor ids` (`p1`…`p9` phases differ pairwise by more than 0.05); `orbit elements respect E_MAX and INC_MAX`; `solveKepler satisfies E − e·sin E = L`; `Kepler III per level` (`ν²a³/(P+μ) = G_LEVEL[l]` within 1e-9); `closer is faster`; `heavier parent is faster`; `reference periods` (level 1 at 12 around 1 → 30 s; level 2 at 2.5 around 0.003 → 10 s; level 3 at 1.2 around 9e-6 → 7 s; ±1e-6); `system floor` (innermost moon at 3 s → factor 0.5; at 8 s → 1); `spring is stable for dt of 60 s`; `spring settles to 2% in 2 s at SPRING_OMEGA`; `displayRadius grows and clamps`; `massRatio grows to 1M tokens and clamps` (0 → 0.001, 100k → 0.0019, 500k → 0.0055, 2M → 0.01).
- [ ] **Step 2: Run** `npx vitest run web/test/sim`. Expected: FAIL. **Step 3:** implement. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: kepler, spring and mass primitives`.

### Task 6: System layout and step

**Files:** Create `web/src/sim/layout.ts`, `web/src/sim/system.ts`, `web/test/fixtures/systems.ts`. Test: `web/test/sim/layout.spec.ts`, `web/test/sim/system.spec.ts`.

**Interfaces:**
- `layout.ts`:
  ```ts
  type LayoutNode = { id: string; level: number; radius: number; mu: number; e: number; start: number; children: LayoutNode[] }
  type Placed = { id: string; a: number; extent: number }
  function systemExtent(n: LayoutNode, P: number): number
  function placeChildren(parent: LayoutNode, P: number): Placed[]
  ```
  Slots in start order. First: `a₁(1−e₁) = R_parent + FIRST_MARGIN·s + X₁`. Next: `aₖ(1−eₖ) = aₖ₋₁(1+eₖ₋₁) + Xₖ₋₁ + Xₖ + C_H·(hₖ₋₁ + hₖ) + GAP_MARGIN·s`, with `h = hillTerm(level, μ, P)` (fixed per body, so gaps add). `X` of a body with moons = `a_last(1+e_last) + X_last`. Layout reads the springs' current values (`r.x`, `mu.x`), not the targets.
- `system.ts`:
  ```ts
  type Phase = 'forming' | 'orbit' | 'spiral' | 'fade' | 'gone'
  type Body = { id: string; parentId: string | null; level: number; row: AgentRow; r: Spring; mu: Spring; a: Spring; L: number;
                el: ReturnType<typeof orbitElements>; phase: Phase; phaseT: number; missing: number;
                local: Vec3; bary: Vec3; world: Vec3; spinAngle: number }
  type World = { bodies: Map<string, Body>; t: number }
  function createWorld(): World
  function applySnapshot(w: World, s: Snapshot): World
  function stepWorld(w: World, dt: number, speed = 1): World
  function wobbleOffset(w: World, id: string, gain = WOBBLE_GAIN): Vec3   // render only
  function trailArcDeg(ageMs: number): number
  function subtreeMass(w: World, id: string): number
  ```
  Frames: `local` is the body's position relative to its parent system's barycenter. `bary` is the barycenter of the body's own subtree in world space. `world` of the body = its system's `bary` + offset that puts the system's barycenter there. Concretely, for a parent with children: parent `world = bary_parent − Σ(Mᵢ·localᵢ)/(P + ΣMᵢ)`, child `bary_i = world_parent_system_center + localᵢ`, with `Mᵢ = subtreeMass`. The sun's system barycenter is the origin.
  Status → phase: `done` → `spiral` (fixed path to the parent over `DONE_SPIRAL_S`, radius target 0, lift above the plane by `max(inner extents) + a·sin(INC_MAX) + 0.5·s`); `failed`, `stopped` → `fade` in place (1.5 s); a body whose row is missing → `spiral`; after its phase ends, `gone`; a `gone` body whose row is missing in two snapshots is deleted. A row that runs again revives the same body to `orbit`. A new body starts with `a` at its computed slot (`v = 0`), `r` at 0 and `mu` at 0 (phase `forming`). Re-parenting converts the world position into the new frame, then springs `a`. `a` uses `A_OMEGA`; `r` and `mu` use `SPRING_OMEGA`. ν per body from `meanMotion`, then times the system's `systemFloorFactor`. Views call `dispose()` on `gone` bodies (Task 9).

- [ ] **Step 1: Write failing tests** in `layout.spec.ts`: `orbits never overlap` (200 seeded random systems, up to 20 children, tokens 0..1M, `e` up to `E_MAX`, random moons); `moon heavier in tokens than its planet still fits`; `a growing body pushes the outer bodies out and leaves the inner ones`; `a new body with 0 tokens has a valid slot`; `layout stays compact` (fixture `six-mix`: sun 120k, planets 4k, 20k, 50k, 100k, 150k, 180k → outer `a ≤ 3·A_LEVEL[1]`; fixture `twenty-heavy`: 20 planets at 400k → outer `a ≤ 18·A_LEVEL[1]`; fixture `example-6p8m`: 6 planets 4k–180k and 8 moons over 3 planets → each innermost moon orbits in 5 to 20 s, and every moon in under 60 s).
- [ ] **Step 2: Write failing tests** in `system.spec.ts`: `barycenter is at the origin` (`Σ m·world = 0` over all bodies within 1e-9, sun mass `P_SUN`, a planet with a heavy moon included); `positions are continuous` (one 16 ms step after a 10× token change moves no body more than `ν·a·dt + A_OMEGA·|Δa|·dt·1.2 + 0.05`; halving dt halves the step within 10%); `no order change without new or ended bodies`; `an inner body's removal moves outer bodies in within 5 s`; `a resumed body comes back`; `failed and stopped fade in place; done spirals`; `a missing row spirals, then the body is deleted`; `the done spiral crosses no inner orbit` (its min height while inside an inner apoapsis exceeds that orbit's max height); `an orphan attaches to the sun`; `a new body grows from radius 0 at its slot`; `dt is clamped`; `trailArcDeg` (0 → 30, 10 min → 130, 2 h → 330); `wobble is clamped to a quarter of the first gap`.
- [ ] **Step 3: Run** `npx vitest run web/test/sim`. Expected: FAIL. **Step 4:** implement. **Step 5:** run. Expected: PASS.
- [ ] **Step 6: Commit** `feat: hierarchical kepler system with hill spacing and barycenters`.

### Task 7: Demo source

**Files:** Create `web/src/data/demo.ts`. Modify `web/src/main.ts`. Test: `web/test/demo.spec.ts`.

**Interfaces:**
- `createDemo(opts: { seed: number; now: () => number }): Source`. One snapshot a second: main (`claude-opus-5-5`, `high`); over 2 minutes, 6 planets across all 5 families and efforts `low`..`max`; 8 moons on 3 planets, one moon of a moon; tokens grow; one agent ends and resumes 20 s later; one `failed`; one `stopped`; one `waiting-children`. Loops after 5 minutes. `depthLimit: 3`. Same seed and clock → same snapshots.
- `createLoadFixture(n: number): Snapshot` — `n` active bodies (planets and moons, mixed families), for the frame-time check.
- URL parameters in `main.ts`: `?demo=1` uses the demo (no pairing needed); `seed=<n>` (default 1); `clock=fixed` starts `now` at `1_800_000_000_000` and advances only with frames; `t=<seconds>` runs the demo and the simulation ahead by that much before the first frame (in 0.1 s steps); `load=<n>` uses `createLoadFixture(n)`.

- [ ] **Step 1: Write failing tests:** `is repeatable for one seed`; `covers every family, effort and status within 5 minutes`; `has a moon of a moon`; `a resumed agent keeps its id`; `load fixture has n active bodies`.
- [ ] **Step 2: Run** `npx vitest run web/test/demo.spec.ts`. Expected: FAIL. **Step 3:** implement. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Commit** `feat: seeded demo source and load fixture`.

### Task 8: Renderer base, sun, camera and controls

**Files:** Create `web/src/render/{scene,loop,sky,sun,pick}.ts`, `web/src/render/glsl/{noise,sun.frag,sky.frag}.glsl`, `web/src/ui/controls.ts`. Modify `web/src/main.ts`. Test: `web/test/render/loop.spec.ts`, `web/test/render/pick.spec.ts`.

**Interfaces:**
- `scene.ts`: `createStage(canvas): Stage` with `renderer` (ACES, sRGB), `scene`, `camera` (fov 45, far plane from the fitted radius × 4), `controls` (`OrbitControls`), `composer` (render target `HalfFloatType`, `samples: 4`; `RenderPass` → `UnrealBloomPass` (threshold 1.2, strength 1.1, radius 0.4) → `OutputPass`), `css2d`, `resize()` (calls `composer.setSize`, then `bloom.setSize(w/2, h/2)`), `fitTo(radius)` (until the user moves the controls), `follow(id: string | null)` (keeps the target on that body's `world` each frame; `null` returns to fit), `dispose()`.
- `loop.ts`: `startLoop(step: (dt: number) => void, raf = (cb) => requestAnimationFrame(cb), now = () => performance.now()): () => void` (dt seconds, clamped to `DT_MAX`); `adaptPixelRatio(state: { ratio: number; frames: number[]; stableSince: number }, frameMs: number, nowMs: number, max: number): typeof state` (median of the last 60 frames over 20 ms → ratio −0.25, min 1; under 17.2 ms for 5 s → +0.25, max `max`; after a raise that slows frames, go back).
- `pick.ts`: `pickBody(stage, world, x: number, y: number): string | null` (raycast against body spheres, nearest hit).
- `sky.ts`: `createSky(renderer): { object: THREE.Object3D; dispose(): void }` — 6000 seeded star points; nebula baked once into a cube render target.
- `sun.ts`: `createSun(): SunView` with `update(row, radius, t)`, `dispose()`; granulation and limb darkening; emissive output above 1 (HDR) so it alone passes the bloom threshold; corona sprite; a white `PointLight` (decay 0).
- `controls.ts`: `renderControls(el, opts: { speed: number; onSpeed(s: number): void; onFit(): void })` — speed buttons 0.25×, 1×, 4×, 16×, and "Fit".
- `main.ts` wires: source → `applySnapshot`; loop → `stepWorld(w, dt, speed)` → views; tree `onSelect` and canvas click (`pickBody`) → `follow(id)` and selection; hover → selection highlight for labels (Task 11).

- [ ] **Step 1: Write failing tests:** `loop clamps dt to 0.1 s`; `loop works with the default clock` (no throw with a real `performance`); `adaptPixelRatio lowers on slow frames`; `adaptPixelRatio raises after 5 s of fast frames and stays in bounds`; `pickBody returns the nearest hit` (fake raycaster).
- [ ] **Step 2: Run** `npx vitest run web/test/render`. Expected: FAIL. **Step 3:** implement. Bodies other than the sun draw as grey spheres for now. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Visual check.** Run `npx playwright install chromium` once. `npm run dev`; screenshot `/?demo=1&clock=fixed&t=90` with a 20-line Playwright script (Task 12 grows it). Read the image. Expected: a glowing sun, stars, grey spheres in orbit, no console errors. Click a sphere in a second run: the camera follows it.
- [ ] **Step 6: Commit** `feat: renderer, sky, sun, picking and camera follow`.

### Task 9: Planets with weather and eclipses

**Files:** Create `web/src/render/{planet,bake,eclipse,presets}.ts`, `web/src/render/glsl/{planet-surface,clouds,atmosphere}.frag.glsl`, `web/src/render/glsl/eclipse.glsl`. Test: `web/test/render/presets.spec.ts`, `web/test/render/eclipse.spec.ts`.

**Interfaces:**
- `presets.ts`: `familyOf(model: string | null): Family` (`'haiku'|'sonnet'|'opus'|'fable'|'other'`, substring match); `effortLevel(e: string | number | null): 0|1|2|3|4|5` (`low` 1 … `max` 5; a number or null → 0); `PLANET_PRESETS: Record<Family, PlanetPreset>`; `WEATHER: Record<0|1|2|3|4|5, Weather>` (`coverage`, `flowSpeed`, `cyclones`, `lightning`, `aurora`; 0 and 2 = medium clouds; 1 calm thin; 3 cyclones; 4 + lightning; 5 + aurora); `octavesFor(pixelRadius: number): number` (2 under 8 px, 4 under 64 px, else 6).
- `bake.ts`: `bakeSurface(renderer, material, size: number, type = THREE.UnsignedByteType): { texture: THREE.CubeTexture; dispose(): void }`.
- `eclipse.ts`: `pickOccluders(world, id, max = 4): Body[]` (children, plus the parent when the parent is not the sun, nearest first); `shadowFactor(p, sunPos, sunR, occ): number` (TypeScript twin of `eclipse.glsl`: 1 lit, 0 umbra, soft penumbra by angular overlap).
- `planet.ts`: `createPlanet(stage, body): PlanetView` with `update(body, t, occluders, pixelRadius)` and `dispose()`. One surface material for all families, compiled at load (`renderer.compile`). Base surface baked at 512. Cloud sphere at 1.02 R with live noise (octaves from `octavesFor`); atmosphere rim at 1.06 R; spin and tilt from `el`.

- [ ] **Step 1: Write failing tests:** `familyOf` for `claude-haiku-4-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-2`, `gpt-6`, `null`; `effortLevel` for each level, `7`, `null`; `WEATHER coverage rises from level 1 to 5`; `octavesFor` thresholds; `pickOccluders gives a planet its moons, not the sun`; `pickOccluders gives a moon its planet`; `shadowFactor is 0 in the umbra, 1 far away, between in the penumbra`.
- [ ] **Step 2: Run** `npx vitest run web/test/render`. Expected: FAIL. **Step 3:** implement. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Visual check** at `/?demo=1&clock=fixed&t=90`: an overview, and one close-up per family (select each planet in the tree). Read the images. Expected: five clearly different surfaces; cloud amount rises with effort; a moon shadow on a planet in at least one frame; an ice world does not bloom; no console errors.
- [ ] **Step 6: Commit** `feat: planets with family surfaces, weather and eclipses`.

### Task 10: Moons with craters and rilles

**Files:** Create `web/src/render/moon.ts`, `web/src/render/glsl/moon-surface.frag.glsl`. Modify `web/src/render/presets.ts` (`MOON_PRESETS: Record<Family, MoonPreset>`: ice, pale regolith, dark basalt, glassy, rust for haiku, sonnet, opus, fable, other). Test: extend `web/test/render/presets.spec.ts`.

**Interfaces:**
- `createMoon(stage, body): MoonView` with `update(body, t, occluders, pixelRadius)` and `dispose()`. Bake at 256 with `THREE.HalfFloatType`: color plus a height field with craters (cellular noise: raised rim, bowl, central peak on large craters, rays on young craters) and rilles (narrow ridged-noise lines). The live shader does bump lighting from the baked height, eclipse shadows, and tidal lock (it faces its parent each frame).

- [ ] **Step 1: Write failing test:** `MOON_PRESETS has a distinct terrain for every family`. **Step 2:** run. Expected: FAIL. **Step 3:** implement. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Visual check:** close-up of a half-lit moon at `/?demo=1&clock=fixed&t=120`. Read the image. Expected: lit crater rims and shadowed floors near the terminator, no banding, visible rilles, the planet's shadow on the moon in at least one frame.
- [ ] **Step 6: Commit** `feat: cratered moons with rilles, relief and tidal lock`.

### Task 11: Gauge rings, trails, labels, status looks, key, motion

**Files:** Create `web/src/render/{gauge,trail,labels,status}.ts`, `web/src/ui/{key,motion}.ts`. Modify `web/src/main.ts`. Test: `web/test/render/gauge.spec.ts`, `web/test/render/labels.spec.ts`, `web/test/ui/motion.spec.ts`, `web/test/ui/key.spec.ts`.

**Interfaces:**
- `gauge.ts`: `gaugeGeometry(fill: number | null, effort: 0|1|2|3|4|5): { arcEnd: number; thick: boolean; ticks: number; dashed: boolean }` (`arcEnd` in [0, 2π] clockwise from the top; `thick` at fill ≥ 0.8; null fill → `dashed`); `createGauge(): GaugeView` (camera-facing at 1.25 R; slow pulse when `thick`; `dispose()`).
- `trail.ts`: `createTrail(body): TrailView` — a line in the parent's frame, arc from `trailArcDeg`, fading to its tail; `dispose()`.
- `labels.ts`: `layoutLabels(items: { id; x; y; depth; w; h; isMoon; isFocus }[], zoomNear: boolean): Set<string>` (moons only when focused or `zoomNear`; on overlap the nearer wins); `createLabels(stage)` — CSS2D objects with `textContent`: name, `modelLabel`, age, fill %; `remove(id)` deletes its DOM node.
- `status.ts`: `statusLook(status: Status): { dim: number; cloudSpeed: number }`; `burst(kind: 'done' | 'failed' | 'stopped')` effects (done: small white flash; failed: red burst; stopped: grey fade), at most 3 flashes a second across the scene.
- `motion.ts`: `motionPrefs(mq: (q: string) => { matches: boolean }): { reduced: boolean; orbitSpeed: number; flashes: boolean; cameraFly: boolean }` (reduced → 0.25, false, false). `main.ts` multiplies the user speed by `orbitSpeed`.
- `key.ts`: `renderKey(el, depthLimit: number | null)` — surface types, gauge ring, ticks; the line `Nested agents are off, so no moons appear.` when `depthLimit === 1`.

- [ ] **Step 1: Write failing tests:** `gaugeGeometry` for fill 0, 0.5, 0.8, 1, null and each effort; `layoutLabels hides moons unless focused or zoomed`; `layoutLabels lets the nearer label win`; `statusLook dims waiting and idle, not waiting-children`; `burst rate is at most 3 a second`; `motionPrefs` for both media results; `renderKey shows the depth line only for depthLimit 1`.
- [ ] **Step 2: Run** `npx vitest run web/test`. Expected: FAIL. **Step 3:** implement and wire. **Step 4:** run. Expected: PASS.
- [ ] **Step 5: Visual check** at `/?demo=1&clock=fixed&t=180`. Read the image. Expected: every body has a gauge ring with ticks; trails differ in length; labels do not overlap; the key is readable; in a run from `t=170`, a done planet spirals in without crossing other orbits.
- [ ] **Step 6: Commit** `feat: gauge rings, trails, labels, status looks, key and motion`.

### Task 12: Smoke, frame time, README, release

**Files:** Create `scripts/smoke.mjs`, `scripts/frametime.mjs`, `README.md`, `.claude-plugin/marketplace.json`, `docs/screenshot.png`. Modify `.gitignore` (remove the `web/dist/` line).

**Interfaces:**
- `scripts/smoke.mjs`: runs `npm run build` first, always. Part A (transport): starts the bridge (temp 0700 folder, secret on stdin), posts a fixture snapshot over the socket, gets a pair code, opens headless Chromium at `/#pair=…`, and asserts the tree shows the fixture's agents. Part B (look): opens `/?demo=1&clock=fixed&seed=1&t=180`, waits 3 s, saves `test-results/smoke.png`, and asserts `renderer.info.memory.textures` is the same after two demo loops (`t=180` and `t=480`) within 2. Exits 1 on any console error or page error. Chromium flags: `--use-angle=metal` on macOS; `--enable-unsafe-swiftshader` when no GPU.
- `scripts/frametime.mjs`: headed Chromium with `--disable-gpu-vsync --disable-frame-rate-limit`; for (a) `/?load=20&clock=fixed` overview and (b) the same with the largest planet followed (it must fill at least 60% of the viewport height), measures delivered frames over 10 s of real time; prints median and p95 frame time; exits 1 when a median is over 16.7 ms.

- [ ] **Step 1:** Write both scripts. Run `npm run smoke`. Expected: exit 0; read `test-results/smoke.png` and confirm the scene.
- [ ] **Step 2:** Run `npm run frametime` on an M-series laptop. Expected: both medians ≤ 16.7 ms. If not, lower cost in this order: cloud octaves, bloom to quarter resolution, planet bake 256, pixel-ratio cap 1.5. Record the numbers in the commit body.
- [ ] **Step 3:** Write `README.md` (STE style): what it shows; install (`/plugin marketplace add tensorgroup/agent-orrery`, then `/plugin install agent-orrery@agent-orrery`); `/orrery`, `/orrery demo`; the encoding table; the depth-limit note (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`); privacy and the security model; Node 22 requirement; development commands; noise credit; MIT. Copy `test-results/smoke.png` to `docs/screenshot.png`.
- [ ] **Step 4:** Write `.claude-plugin/marketplace.json` (as Capybara Onsen's). Remove `web/dist/` from `.gitignore`. Run `npm test && npm run typecheck && claude plugin validate . && npm run build`. Expected: all pass.
- [ ] **Step 5: Commit** `chore: release build, smoke and frame-time scripts, README` with `web/dist/`.
