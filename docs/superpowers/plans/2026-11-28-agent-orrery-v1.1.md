# Agent Orrery v1.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Agent Orrery 0.2.0.
- A marketplace install puts only the run-time files into the plugin cache, and runs no `npm install`.
- The release fixes the v1 faults that a user hits or that break a spec rule.

**Architecture:**
- The run-time plugin moves into a `plugin/` folder, and `.claude-plugin/marketplace.json` points at `./plugin`.
- `plugin/` holds no `package.json` and no lockfile, so Claude Code runs no install for it.
- The dev toolchain stays at the repo root and builds into `plugin/web/dist`. The toolchain is `package.json`, the lockfile, the Vite and Vitest config, `web/src`, `web/test`, the scripts and the docs.
- The other tasks are small, separate fixes in the hooks module, the bridge and the page.

**Tech Stack:** Node 22+, TypeScript 7, Vite 8, Vitest 5, three.js 0.187, Playwright, and the Claude Code plugin API (`claude plugin test`, `claude plugin validate`).

**Spec:** `docs/superpowers/specs/2026-11-27-agent-orrery-design.md`. Task 1 updates its package layout lines. v1 plan: `docs/superpowers/plans/2026-11-27-agent-orrery.md`.

## Global Constraints

- The plugin needs no npm package at run time. `plugin/` must never hold a `package.json`, `package-lock.json`, `npm-shrinkwrap.json` or `bun.lock`. Claude Code installs dependencies only when the plugin root has both a `package.json` and a supported lockfile, and the install cannot be turned off.
- A marketplace copy of the plugin holds only `plugin/`. No run-time file in `plugin/` may import or read a path outside `plugin/`.
- Version 0.2.0 goes in five fields in four files:
  - `plugin/.claude-plugin/plugin.json`
  - `package.json`
  - `package-lock.json` (2 fields)
  - `.claude-plugin/marketplace.json`, as `plugins[0].version`
- `plugin/web/dist/` is committed, so a marketplace install works without a build. Only Task 12 commits a rebuilt dist. Tasks 2–11 may build, but they restore `plugin/web/dist/` before their commit (`git checkout -- plugin/web/dist`).
- Spec values stay as written:
  - Bloom threshold 1.2: "only the sun and the short done and failed bursts pass".
  - The page goes stale after "no snapshot for 15 s".
  - The plugin "drops the agent 10 s" after `endedAt`.
  - The redirect file: "The plugin deletes the file after 30 s, and when the bridge stops."
- No network traffic off the machine.
- README and user text use plain, short sentences.
- One commit per task. Commit subjects use `feat:`, `fix:`, `docs:` or `chore:`.

## Review Focus

1. **A plugin file still reaches outside `plugin/`.** The marketplace copy then fails to load its hooks or to serve its page. Task 1 runs the installed copy live, under a throwaway config, not only from the checkout.
2. **A user updates from 0.1.0.** The update must give a 0.2.0 cache folder with no `node_modules` and a plugin that works. Task 1 proves the update path as well as a fresh install.
3. **A reload, quit or closed terminal soon after `/orrery`.** The pairing redirect file must not stay on disk, and an old bridge must not delete the file of a new one. Task 4 tests a reload, SIGTERM, SIGHUP, idle exit and the inode guard.
4. **A narrow window (640 px or less), or a keyboard-only user.** The stage stays visible. Every tree row stays reachable and visible. Focus stays in the tree while rows come and go. Tasks 7 and 8 test this.
5. **Linux with a BusyBox `setsid`, or a browser that stays in the foreground.** `/orrery` must still open the page, and the opener must not hold the plugin's pipes. Task 3 tests this.

---

### Task 1: Runtime-only plugin folder

**Files:**
- Move (`git mv`) into `plugin/`:
  - `.claude-plugin/plugin.json`
  - `hooks/`, `contract/`, `types/`
  - `bridge/*.mjs` (not `bridge/test/`)
  - `tests/*.test.ts`
  - `web/dist/`
  - `tsconfig.json` (the hooks tsconfig)
- Move `bridge/test/*.test.mjs` to `tests/bridge/`. The cache then gets no bridge tests.
- Copy `LICENSE` to `plugin/LICENSE`.
- Delete the old generated root folder `.claude-plugin/types/` (untracked).
- Modify:
  - `.claude-plugin/marketplace.json`: `"source": "./plugin"`, and `plugins[0].version`
  - `package.json`: the scripts and `version`
  - `package-lock.json`: both `version` fields
  - `web/vite.config.ts`: `outDir: '../plugin/web/dist'`, `emptyOutDir: true`
  - `web/tsconfig.json`: replace `"../contract"` with `"../plugin/contract"`
  - every import of `contract/snapshot` in `web/src` (5 files) and in `web/test` (10 files, one of them a dynamic `import()` in `web/test/render/status.spec.ts`)
  - `tests/bridge/server.test.mjs`, `auth.test.mjs`, `guard.test.mjs`: the `../server.mjs`, `../auth.mjs` and `../guard.mjs` paths become `../../plugin/bridge/*.mjs`
  - `scripts/smoke.mjs` and `scripts/frametime.mjs`: `BRIDGE` and `DIST` under `plugin/`
  - `.gitignore`: `plugin/.claude-plugin/types/` replaces `.claude-plugin/types/`
  - `plugin/.claude-plugin/plugin.json`: add `"network": { "hosts": [] }`, set `"version": "0.2.0"`, and add `"engines": { "claude-code": ">=2.1.332" }`. 2.1.332 is the build v1 was tested on. The API types say a build that does not know a hook name refuses the whole module, and that the range is honoured from 2.1.323.
  - the spec's "Package layout" lines that say the repo root is the plugin, and that "A marketplace install copies the repository"
- Create: `tests/layout.test.mjs` (run by `node --test`)

**Interfaces:**
- Produces the layout that every later task uses:
  - hooks: `plugin/hooks/*.ts`, with tests in `plugin/tests/*.test.ts`
  - bridge: `plugin/bridge/*.mjs`, with tests in `tests/bridge/*.test.mjs`
  - page source: `web/src`, with tests in `web/test`, built to `plugin/web/dist`
  - contract: `plugin/contract/snapshot.ts`
- `npm test` = `vitest run && node --test "tests/*.test.mjs" "tests/bridge/*.test.mjs" && claude plugin test plugin`.
- `npm run typecheck` = `tsc -p plugin && tsc -p web`.
- For a local session, use `claude --plugin-dir ./plugin`.

- [ ] **Step 1: Move the files and rewire the paths listed above.** Change no file content other than paths, versions, `network`, `engines` and the spec layout lines. `plugin/hooks/register.ts` builds `${root}/bridge/server.mjs` and `${root}/web/dist` from the plugin root. Both paths stay valid inside `plugin/`. README edits belong to Task 2.
- [ ] **Step 2: Regenerate the API types.** Claude Code writes `plugin/.claude-plugin/types/` when it loads the plugin from `plugin/`. Start `claude --plugin-dir ./plugin` once in tmux, wait for the prompt, and exit. Check that `plugin/.claude-plugin/types/claude-code/index.d.ts` exists.
- [ ] **Step 3: Write `tests/layout.test.mjs`.** The plugin test kit has no file access, so this test runs under `node --test`. It asserts these points:
  - `plugin/` holds none of `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `bun.lock`.
  - No `.ts`, `.mjs` or `.json` file under `plugin/` resolves outside `plugin/`. The check covers relative import specifiers and `hooks.json` module paths. Skip `web/dist` and `.claude-plugin/types`. Bare specifiers (`claude-code`, `node:*`) are allowed.
  - `plugin/web/dist/index.html` exists.
  - The five version fields equal the version in `plugin/.claude-plugin/plugin.json`. Do not hard-code `0.2.0`.
  - `.claude-plugin/marketplace.json` has `plugins[0].source === './plugin'`.
- [ ] **Step 4: Run the gate.** Run `npm run typecheck && npm test && npm run build && claude plugin validate . && claude plugin validate plugin && npm run smoke`.
  - Expected: all pass, and the build writes `plugin/web/dist`.
  - `git status` shows no root `web/dist` and no root `.claude-plugin/types`.
  - Use `command claude` if a shell alias adds flags.
  - Then restore the dist (`git checkout -- plugin/web/dist`) if the build changed only hashes. The moved dist is the v1 build, and Task 12 rebuilds it.
- [ ] **Step 5: Commit** with the subject `fix: ship only run-time files in the plugin folder`.
- [ ] **Step 6: Install proof (controller).** Use a git-hosted marketplace. A `./path` marketplace loads in place and does not show the cache. Serve a bare clone over smart HTTP on 127.0.0.1.
  - **(a) Update path.**
    1. In a throwaway `CLAUDE_CONFIG_DIR`, point the clone's HEAD at the v1 commit `8cb236f`.
    2. Run `claude plugin marketplace add <url>` and `claude plugin install agent-orrery@agent-orrery`. Expect `0.1.0`, about 145 MB.
    3. Point HEAD at the branch head.
    4. Run `claude plugin marketplace update agent-orrery` and `claude plugin update agent-orrery@agent-orrery`.
    5. Record the `du -sh` of `cache/agent-orrery/agent-orrery/0.2.0`, its file list, and what happened to the `0.1.0` folder.
  - **(b) Fresh install** in a second throwaway config.
  - In both cases, `0.2.0` must hold no `node_modules`, `package.json` or lockfile.
  - **(c) Run the installed copy.** Run `claude` under the throwaway config of (b), with no `--plugin-dir`. Type `/orrery`. Pair with headless Playwright using a code minted on the bridge socket (the opener tab takes the printed code). Check that `/events` streams the main row.
  - In the same run, note what the install said: "active at once" or "run /reload-plugins". Task 2's README text must match.
  - If the throwaway config needs a login, use the smallest step that does not touch the user's real settings, and record which step was used.

### Task 2: README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Replace "Then restart Claude Code."** Use this text: "The plugin is active at once. If the install asks for it, run `/reload-plugins`." Match what Task 1 Step 6(c) saw.
- [ ] **Step 2: Add an "Update" section.** It gives `claude plugin update agent-orrery@agent-orrery`. Then add one sentence: version 0.2.0 no longer installs npm packages into the plugin cache.
- [ ] **Step 3: Add one line to the security section.** Use this text: "Other plugins that you install run with your rights. They are outside this threat model."
- [ ] **Step 4: Update the "Development" section for the new layout:**
  - `npm run build` builds `plugin/web/dist`. This is the line that now says `web/dist/` is committed.
  - Local use is `claude --plugin-dir ./plugin`.
  - The tests live in `web/test`, `tests/` and `plugin/tests`.
- [ ] **Step 5: Commit** with the subject `docs: install, reload, update and develop steps for 0.2.0`.

### Task 3: Linux opener: probe `setsid -f`, close the opener's stdio

**Files:**
- Modify: `plugin/hooks/register.ts` (`openerArgv`, `hasSetsid`, `openPage`)
- Test: `plugin/tests/plugin.test.ts`

**Interfaces:**
- `openerArgv(target: string, sysname: string, hasSetsidF: boolean): string[]`
  - Darwin: `['open', target]`. Unchanged.
  - Linux with `setsid -f`: `['sh', '-c', 'exec setsid -f xdg-open "$1" </dev/null >/dev/null 2>&1', 'orrery-open', target]`.
  - Linux without it: `['sh', '-c', 'exec xdg-open "$1" </dev/null >/dev/null 2>&1', 'orrery-open', target]`.
  - The target is a positional argument. It is never parsed by the shell.
- `hasSetsid($)` runs `['sh', '-c', 'setsid -f true']` and returns true only on exit code 0. A BusyBox `setsid` has no `-f` and exits 1.

- [ ] **Step 1: Write the failing tests.**
  - The three argv shapes above.
  - `hasSetsid` returns false when the fake `process.run` gives exit code 1 for `setsid -f true`.
  - A target with a space, a quote or `$(…)` reaches `argv[4]` unchanged.
- [ ] **Step 2: Run `claude plugin test plugin`. Expected: FAIL.**
- [ ] **Step 3: Implement the interfaces above.**
- [ ] **Step 4: Run `npm test`. Expected: PASS.**
- [ ] **Step 5: Run a Linux check (docker).** Use `ubuntu:24.04` and `alpine:3.21`, with a stub `xdg-open` that records its args and then sleeps 60 s.
  - Run the new argv from a parent shell with piped stdout. Assert that the parent's stdout pipe reaches EOF at once.
  - Kill the parent's process group (`kill -TERM -<pgid>`). Assert that the stub survives on Ubuntu.
  - Control run: plain `xdg-open` with no `setsid`, killed the same way, must die.
  - On Alpine, assert that `hasSetsid` is false and that the fallback argv runs the stub.
  - Record the output.
- [ ] **Step 6: Commit** with the subject `fix: Linux opener works without setsid -f and holds no pipes`.

### Task 4: Redirect file cleanup on reload and on bridge exit

**Files:**
- Modify: `plugin/hooks/register.ts` (`startBridge`)
- Modify: `plugin/bridge/server.mjs` (`shutdown`, the signal handlers)
- Test: `plugin/tests/plugin.test.ts`, `tests/bridge/server.test.mjs`

The redirect path is `<socket path without .sock>.html`, built from the socket path. The socket can be in a temp folder when the data path is long (`socketFor`). Never assume `<data>/run/`.

- [ ] **Step 1: Write the failing tests.**
  - `plugin.test.ts`, "a reload removes the old redirect file before the new spawn":
    - Seed a wanted bridge record as the existing seeded-state test does. Do not run `/orrery` in this module, so the module has no `S.redirect`, as after a real reload.
    - Run `session.start`.
    - Assert that `['rm', '-f', '<socket minus .sock>.html']` runs before the node spawn. Use one ordered log of runs and spawns. The fake now keeps them in separate arrays.
    - Add a case with a long data path, where the socket is in the temp folder.
  - `server.test.mjs`:
    - "SIGTERM removes the sibling redirect file", "SIGHUP removes it" and "idle exit removes it": place a regular file `b.html` next to `b.sock`, trigger each exit, and assert that `b.html` is gone.
    - "a symlink named b.html is not removed": assert that `lstatSync('b.html').isSymbolicLink()` is still true after the exit.
    - "an old bridge does not remove a new bridge's file": replace `b.sock` with another socket (a new inode) before the old bridge exits. Assert that `b.html` stays.
- [ ] **Step 2: Run the tests. Expected: FAIL.**
- [ ] **Step 3: Implement.**
  - `startBridge` removes the redirect path for the saved socket before the spawn.
  - `shutdown()` unlinks the sibling `.html` only when both are true: `lstat` says it is a regular file, and the socket at `own.path` is still the bridge's own inode. Check this before the socket unlink.
  - Add SIGHUP to the signal handlers, with the same path as SIGTERM.
- [ ] **Step 4: Run `npm test`. Expected: PASS.**
- [ ] **Step 5: Commit** with the subject `fix: remove the pairing redirect file on reload and bridge exit`.

### Task 5: The stopped burst stays under the bloom threshold

**Files:**
- Modify: `web/src/render/status.ts`: the burst `KINDS` table, and the comments that claim the stopped burst cannot pass 1.2
- Test: `web/test/render/status.spec.ts`

- [ ] **Step 1: Write the failing test** "stopped burst uses NormalBlending under 1.0".
  - After a stopped burst, the mesh material has `blending === THREE.NormalBlending`, and its highest color channel is less than 1.
  - A failed burst and a done burst keep `THREE.AdditiveBlending`.
- [ ] **Step 2: Run `npx vitest run web/test/render/status.spec.ts`. Expected: FAIL.**
- [ ] **Step 3: Give each burst kind its own `blending`.** Stopped uses `NormalBlending`. Done and failed keep `AdditiveBlending`. Correct the comments.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`. Expected: PASS.**
- [ ] **Step 5: Commit** with the subject `fix: stopped fade never passes the bloom threshold`.

### Task 6: Moon rings fade in the overview

**Files:**
- Modify: `web/src/render/gauge.ts` (`sync`), `web/src/render/constants.ts`, `web/src/main.ts`
- Test: `web/test/render/gauge.spec.ts`

**Interfaces:**
- `gauges.sync(w: World, pos: ReadonlyMap<string, THREE.Vector3>, view: { zoomNear: boolean; selected: string | null; hovered: string | null })`.
- `main.ts` computes `zoomNear` once per frame, before `gauges.sync`, and passes it to the gauges and to the labels.
- New constant: `R.GAUGE_MOON_FAR_OPACITY = 0.35`.
- The ring opacity becomes `presence(b) * labelOpacity(b) * moonFar`. `moonFar` is 0.35 for a body at level 2 or deeper when `!zoomNear` and the body is not selected or hovered. Otherwise it is 1.

- [ ] **Step 1: Write the failing tests.** Use a real `PerspectiveCamera`, a stub renderer and a sun–planet–moon world from `web/test/fixtures/systems.ts`. Step the world so the bodies have a size above 0 and distinct positions. Gauge meshes carry no body id, so find each ring by its position, or tag the meshes with `userData.bodyId` in this task.
  - When not near, the moon ring `uOpacity` is `0.35 ×` the planet value.
  - When near, the two are equal.
  - A selected or a hovered moon has full opacity when not near.
- [ ] **Step 2: Run the tests. Expected: FAIL.**
- [ ] **Step 3: Implement the interfaces above.** Rings stay on all bodies.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`. Expected: PASS.** Then run `npm run build` and take a demo screenshot at `?demo=1&clock=fixed&seed=1&t=180`, 1280×800. The moon rings must read fainter than the planet rings. Restore `plugin/web/dist` before the commit.
- [ ] **Step 5: Commit** with the subject `feat: fade moon gauge rings in the overview`.

### Task 7: Key panel: neutral note color, and a narrow layout that keeps the stage and the tree

**Files:**
- Modify: `web/src/style.css`
- Modify: `scripts/smoke.mjs` (add a narrow-layout part)
- Check `web/index.html` for the order of `#key` and `#tree`.

- [ ] **Step 1: Add the narrow-layout check to the smoke script first, and see it fail on the current CSS.** Run the demo at 640×800 at t=180 with the key open. Assert:
  - `#stage` is at least 240 px high.
  - The `#key` box and the `#tree` box do not overlap.
  - `#controls` does not overlap `#key`.
  - A Playwright `click()` on the last tree row selects it.

  Then run at 1280×800 and assert that `#key` is still inside `#stage`.
- [ ] **Step 2: Fix the note color.** `#key .key-note` uses `var(--dim)` instead of `var(--bad)`. Delete the unused `#key h2` rule.
- [ ] **Step 3: Fix the narrow layout.**
  - Add a new `@media (max-width: 640px)` block after the `#key` rules. An override inside the existing block, which comes before `#key`, has no effect.
  - In the new block, `#key` is a static grid item between the stage and the tree, with a capped height and its own scroll.
  - `main` uses rows such as `minmax(240px, 1fr) auto minmax(120px, 35vh)`. Put the stage, key and tree in those rows, and let the tree scroll.
- [ ] **Step 4: Run `npm run smoke`. Expected: PASS.** Look at the 640 and 1280 screenshots. A live snapshot with `depthLimit: 1` shows the depth note in the dim color. Restore `plugin/web/dist` before the commit.
- [ ] **Step 5: Commit** with the subject `fix: key note color and a narrow layout that keeps stage and tree`.

### Task 8: Tree keyboard: keep focus, keep the tab stop, Home and End

**Files:**
- Modify: `web/src/ui/tree.ts`
- Modify: `web/test/ui/tree.spec.ts`. This file exists and has 10 tests. Add to it; do not replace it.

- [ ] **Step 1: Write the failing tests.**
  - "focused row keeps focus when an earlier sibling drops": render [main, p1, p2], focus the p2 row, then render [main, p2]. Assert that `document.activeElement` is the p2 row, and that p2 was not moved. Spy on `insertBefore`.
  - "focus moves to a neighbor when the focused row drops": focus p1, then render [main, p2]. Assert that the focus is on p2. If there is no next row, the focus goes to the previous row, then to the parent row.
  - "redraw keeps the tab stop on the focused row": select p1, focus p2, then render the same data again. Assert that p2 has `tabIndex 0` and p1 has `tabIndex -1`.
  - "End and Home move focus and the tab stop": End on main focuses the last visible row and gives it `tabIndex 0`. Home focuses main.
- [ ] **Step 2: Run `npx vitest run web/test/ui/tree.spec.ts`. Expected: the new tests FAIL, and the 10 old tests pass.**
- [ ] **Step 3: Implement.**
  - Remove the rows of departed agents before placement, so a row stays in place when an earlier sibling drops.
  - Before the removal, if the focused row will go, pick its neighbor.
  - After placement, focus the remembered row with `focus({ preventScroll: true })`, but only when it is not already focused.
  - The tab stop goes to the focused row first, then the selected row, then the first row.
  - Home and End are handled in the existing keydown handler.
- [ ] **Step 4: Run `npm test`. Expected: PASS.**
- [ ] **Step 5: Commit** with the subject `fix: tree keeps focus and tab stop across redraws; Home and End`.

### Task 9: A new session goes stale too

**Files:**
- Modify: `web/src/data/live.ts` (`nextState`)
- Test: `web/test/live.spec.ts`

- [ ] **Step 1: Write the failing tests.**
  - `nextState('new-session', 'tick', 15_001)` gives `'stale'`.
  - `nextState('new-session', 'tick', 15_000)` gives `'new-session'`.
  - `nextState('stale', 'empty-session', 0)` gives `'new-session'`. This is a regression check; it passes now.
  - The existing live-to-stale cases stay.
- [ ] **Step 2: Run them. Expected: the first test FAILS.**
- [ ] **Step 3: On `tick`, go to `'stale'` from `'live'` or from `'new-session'`** when more than `STALE_MS` has passed since the last snapshot.
- [ ] **Step 4: Run `npm test`. Expected: PASS.**
- [ ] **Step 5: Commit** with the subject `fix: new-session state goes stale when snapshots stop`.

### Task 10: The demo drops ended rows after 10 s

**Files:**
- Modify: `web/src/data/demo.ts` (also the comment that says the agent resumes 20 seconds after it ends)
- Test: `web/test/demo.spec.ts`

- [ ] **Step 1: Write the failing tests, and update the existing tests that the new rule changes.**
  - New: m2 (failed at 90 s) is in the snapshot with status `failed` at 95 s, and is not in it at 101 s.
  - New: the revived planet p4 is present at 85 s and `running` at 89 s, so the demo keeps its revive path.
  - New invariant over a full loop, in 1 s steps: no row in any snapshot has `endedAt !== null` and `t - endedAt >= 10 s`.
  - New: `session.costUsd` never falls from one second to the next inside a loop.
  - Update: the "6 planets, 8 moons" test. Pick a time at which the drop rule leaves that shape, or assert the counts that the new rule gives at 200 s (5 planets, 6 moons). Keep the "moons on 3 planets" and "moon of a moon" checks.
  - Update: the resume-gap assertion becomes `RESUME_GAP_S` (8).
- [ ] **Step 2: Run them. Expected: the new tests FAIL.**
- [ ] **Step 3: Implement.**
  - Leave a row out once the demo time is at or after `endedAt + 10 s`.
  - Keep `total += tokens` for that row, so the session cost does not drop.
  - Set `RESUME_GAP_S` to 8, so the revive comes before the drop.
- [ ] **Step 4: Run `npm test`, then `npm run smoke`. Expected: PASS.** The texture count stays steady across t=180 and t=480. Restore `plugin/web/dist` before the commit.
- [ ] **Step 5: Commit** with the subject `fix: demo drops ended agents after 10 s like the plugin`.

### Task 11: Linux: same-user check on pairing, and a direct URL for sandboxed browsers

**Why:** On Linux, `/orrery` opens a `file://` redirect page in a hidden folder (`~/.claude/plugins/data/…/run/`, or a temp folder). A snap or Flatpak browser cannot read hidden home folders or the host `/tmp`, and Ubuntu's default Firefox is a snap. The redirect file exists only to keep the pairing code off the command line, because other local users can read process arguments. If the bridge refuses `/pair` from any other user, the code on the command line is harmless. Then Linux can open the `http` URL directly.

**Files:**
- Create: `plugin/bridge/peer.mjs`
- Modify: `plugin/bridge/server.mjs` (the `/pair` route and the ready line)
- Modify: `plugin/hooks/register.ts` (the `Ready` type, the ready-line parse, the handoff choice in `/orrery`)
- Modify: the spec, Security and Bridge life cycle sections
- Modify: `README.md`, the security section
- Test: `tests/bridge/peer.test.mjs`, `tests/bridge/server.test.mjs`, `plugin/tests/plugin.test.ts`

**Interfaces:**
- `plugin/bridge/peer.mjs`:
  - `parseProcNetTcp(text: string, v6: boolean): Array<{ local: { addr: string, port: number }, remote: { addr: string, port: number }, uid: number }>`. It decodes the kernel's hex addresses: little-endian 32-bit words, for IPv4 and for IPv6, including IPv4-mapped IPv6.
  - `peerUid(sock: { remoteAddress, remotePort, localAddress, localPort }, read = readFileSync): number | null`. It reads `/proc/net/tcp` and `/proc/net/tcp6`. It finds the entry whose local end is the client's address and port, and whose remote end is the bridge's address and port. It returns that entry's uid. It returns null when there is no entry, or when the files cannot be read.
  - `peerCheckAvailable(read = readFileSync): boolean`. True only on Linux when `/proc/net/tcp` can be read and holds the bridge's own listening socket with the bridge's uid.
- The bridge ready line gains `peerCheck: boolean`. On Linux with `peerCheckAvailable()` true, `/pair` answers 403 unless `peerUid(req.socket) === process.getuid()`. A null result also gives 403 (fail closed).
- `Ready` in `register.ts` gains `peerCheck: boolean`, read as `v.peerCheck === true`.
- In `/orrery` on Linux with `peerCheck` true, the opener gets `http://127.0.0.1:<port>/#pair=<code>` and writes no redirect file. Everywhere else (macOS, or Linux with `peerCheck` false), the redirect file stays as it is now. The printed text is the same in all cases.

- [ ] **Step 1: Write the failing tests.**
  - `peer.test.mjs`: parse fixture lines of `/proc/net/tcp` and `/proc/net/tcp6` copied from a real Linux host (an IPv4 loopback pair, an IPv6 loopback pair, and an IPv4-mapped pair), and assert the decoded addresses, ports and uids. `peerUid` finds the right uid for a given socket, and returns null when no entry matches or the read throws.
  - `server.test.mjs`: inject a fake `/proc` reader (an env var or a test-only flag that the bridge reads only under `NODE_ENV=test`, so no user can set it in normal use). Three cases:
    - Same uid: `/pair` gives 200.
    - Other uid: 403.
    - No entry: 403.
    - When `peerCheckAvailable` is false, the ready line has `peerCheck: false`, and `/pair` behaves as in v1.
  - `plugin.test.ts`:
    - On Linux, with a ready line that has `peerCheck: true`, `/orrery` spawns the opener with the `http` URL and writes no redirect file.
    - With `peerCheck: false`, or on Darwin, the redirect path is unchanged.
- [ ] **Step 2: Run them. Expected: FAIL.**
- [ ] **Step 3: Implement the interfaces above.** Read the `/proc` files only on a `/pair` request, not on every request.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`. Expected: PASS.**
- [ ] **Step 5: Live check in docker (`ubuntu:24.04`, Node 22).**
  - Start the bridge as user `a`.
  - Mint a code over the socket as `a`.
  - POST `/pair` with that code from user `b` (`runuser -u b -- curl …`). Expect 403.
  - POST `/pair` with a fresh code from user `a`. Expect 200 and a ticket.
  - Check that the ready line says `peerCheck: true`.
  - Record the output.
- [ ] **Step 6: Update the spec and the README.**
  - On Linux, the bridge accepts pairing only from the same user. So `/orrery` opens the URL directly, and sandboxed browsers work.
  - On macOS, and on Linux without a readable `/proc/net/tcp`, the redirect file stays.
- [ ] **Step 7: Commit** with the subject `feat: Linux pairing accepts only the same user and opens the URL directly`.

### Task 12: Release build and live checks

**Files:**
- Modify: `plugin/web/dist/` (rebuild) and `docs/screenshot.png` (Task 10 changes the demo at t=180)

- [ ] **Step 1: Run the full gate.** Run `npm run typecheck && npm test && npm run build && claude plugin validate . && claude plugin validate plugin && npm run smoke`. Expected: all pass.
- [ ] **Step 2: Refresh `docs/screenshot.png`** from the demo the same way v1 made it. Read the image.
- [ ] **Step 3: Commit** the rebuilt dist and the screenshot with the subject `chore: 0.2.0 release build`.
- [ ] **Step 4: Run the live check in tmux** with `claude --plugin-dir ./plugin --model sonnet`.
  - Type `/orrery`. Pair headless Playwright with a code minted on the bridge socket. The tree shows the main row.
  - Run one Agent call. A planet appears.
  - Type `/clear`. The page shows a new session, then live data.
  - Read each screenshot.
- [ ] **Step 5: Repeat the install proof from Task 1 Step 6** on the final branch head: the update path, a fresh install, and the installed copy run live.
