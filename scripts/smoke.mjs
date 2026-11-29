// Smoke check. Part A: the bridge path (socket, pairing, page). Part B: the look (demo, screenshot).
// Usage: npm run smoke
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BRIDGE = join(ROOT, 'plugin', 'bridge', 'server.mjs')
const DIST = join(ROOT, 'plugin', 'web', 'dist')
const SHOT = join(ROOT, 'test-results', 'smoke.png')
const SHOTS = join(ROOT, 'test-results')
const T0 = 1_800_000_000_000

const GL_ARGS = process.platform === 'darwin' ? ['--use-angle=metal'] : ['--enable-unsafe-swiftshader']

const errors = []
const cleanups = []
const fail = (msg) => {
  throw new Error(msg)
}

function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${label} console: ${m.text()}`)
  })
  page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`))
}

function socketPost(socketPath, path, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body)
    const req = http.request(
      { socketPath, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, agent: false },
      (res) => {
        let text = ''
        res.on('data', (d) => (text += d))
        res.on('end', () => resolve({ status: res.statusCode, text }))
      },
    )
    req.on('error', reject)
    req.end(data)
  })
}

const row = (id, parentId, name, status = 'running') => ({
  id, parentId, name, label: `${name} label`, model: 'claude-sonnet-5-5', effort: 'medium',
  tokens: 40_000, window: 200_000, start: T0, endedAt: null, status,
})
const fixture = () => ({
  v: 1,
  t: Date.now(),
  session: { startedAt: Date.now() - 60_000, costUsd: 1.23, depthLimit: 3 },
  agents: [
    { ...row('main', null, 'main'), model: 'claude-opus-5-5', tokens: 120_000, window: 1_000_000, start: Date.now() - 60_000 },
    { ...row('a1', 'main', 'Alpha Scout'), start: Date.now() - 30_000 },
    { ...row('a2', 'a1', 'Beta Moon'), start: Date.now() - 20_000 },
  ],
})

async function startBridge() {
  const dir = mkdtempSync(join(tmpdir(), 'orr-'))
  chmodSync(dir, 0o700)
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const socket = join(dir, 'b.sock')
  const child = spawn(process.execPath, [BRIDGE, '--socket', socket, '--dist', DIST], { stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (d) => (stderr += d))
  cleanups.push(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  })
  child.stdin.write(JSON.stringify({ secret: randomBytes(32).toString('hex') }) + '\n')
  const ready = await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`bridge gave no ready line; stderr: ${stderr}`)), 10_000)
    child.stdout.on('data', (d) => {
      out += d
      const nl = out.indexOf('\n')
      if (nl >= 0) {
        clearTimeout(timer)
        resolve(JSON.parse(out.slice(0, nl)))
      }
    })
    child.on('exit', (code) => reject(new Error(`bridge exited ${code}; stderr: ${stderr}`)))
  })
  return { socket, port: ready.port }
}

async function partA(browser, bridge) {
  console.log('Part A: bridge, pairing and page')
  const snap = await socketPost(bridge.socket, '/snapshot', fixture())
  if (snap.status !== 204) fail(`snapshot post gave ${snap.status}`)
  const pc = await socketPost(bridge.socket, '/pair-code')
  if (pc.status !== 200) fail(`pair-code gave ${pc.status}`)
  const { code } = JSON.parse(pc.text)

  const page = await browser.newPage()
  watch(page, 'A')
  await page.goto(`http://127.0.0.1:${bridge.port}/#pair=${code}`)
  await page.waitForFunction(
    () => document.querySelectorAll('#tree li[role="treeitem"]').length >= 3,
    undefined,
    { timeout: 20_000 },
  )
  const text = await page.locator('#tree').innerText()
  for (const name of ['main', 'Alpha Scout', 'Beta Moon']) if (!text.includes(name)) fail(`tree misses "${name}": ${text}`)
  const hash = await page.evaluate(() => window.location.hash)
  if (hash) fail(`the pair code stays in the address: ${hash}`)
  await page.close()
  console.log('  ok: the tree shows the 3 fixture agents')
}

async function partB(browser, bridge) {
  console.log('Part B: demo look')
  mkdirSync(join(ROOT, 'test-results'), { recursive: true })
  const counts = []
  for (const t of [180, 480]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    watch(page, `B t=${t}`)
    await page.goto(`http://127.0.0.1:${bridge.port}/?demo=1&clock=fixed&seed=1&t=${t}`)
    await page.waitForTimeout(3000)
    const hook = await page.evaluate(() => (typeof window.__orrery === 'object' ? window.__orrery.textures() : null))
    if (typeof hook !== 'number') fail('the debug hook is missing in demo mode')
    counts.push(hook)
    if (t === 180) await page.screenshot({ path: SHOT })
    await page.close()
  }
  console.log(`  textures after t=180 and t=480: ${counts.join(', ')}`)
  if (Math.abs(counts[0] - counts[1]) > 2) fail(`texture count grew over a demo loop: ${counts.join(' -> ')}`)
  console.log(`  ok: screenshot at ${SHOT}`)
}

const boxes = (page) =>
  page.evaluate(() => {
    const r = (sel) => {
      const e = document.querySelector(sel)
      if (!e) return null
      const b = e.getBoundingClientRect()
      return { x: b.x, y: b.y, w: b.width, h: b.height }
    }
    return { stage: r('#stage'), key: r('#key'), tree: r('#tree'), controls: r('#controls'), status: r('#status') }
  })
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const fmt = (b) => JSON.stringify(b)

async function partC(browser, bridge) {
  console.log('Part C: key panel and narrow layout')
  mkdirSync(SHOTS, { recursive: true })
  const open = async (viewport) => {
    const page = await browser.newPage({ viewport })
    watch(page, `C ${viewport.width}`)
    await page.goto(`http://127.0.0.1:${bridge.port}/?demo=1&clock=fixed&seed=1&t=180`)
    await page.waitForFunction(() => document.querySelectorAll('#tree li[role="treeitem"]').length >= 2, undefined, { timeout: 20_000 })
    await page.waitForTimeout(1500)
    return page
  }

  const narrow = await open({ width: 640, height: 800 })
  if (!(await narrow.locator('#key details').evaluate((d) => d.open))) fail('the key is not open')
  const n = await boxes(narrow)
  await narrow.screenshot({ path: join(SHOTS, 'narrow.png') })
  if (n.stage.h < 240) fail(`narrow: the stage is ${n.stage.h}px high, need 240 or more: ${fmt(n)}`)
  if (overlap(n.key, n.tree)) fail(`narrow: the key and the tree overlap: ${fmt(n)}`)
  if (overlap(n.controls, n.key)) fail(`narrow: the controls and the key overlap: ${fmt(n)}`)
  const last = narrow.locator('#tree li[role="treeitem"]').last()
  await last.scrollIntoViewIfNeeded()
  await last.locator('> .row').click({ timeout: 5000 })
  if ((await last.getAttribute('aria-selected')) !== 'true') fail('narrow: a click on the last tree row does not select it')
  await narrow.close()
  console.log('  ok: at 640 px the stage, the key and the tree stay apart and the tree works')

  for (const height of [500, 400]) {
    const short = await open({ width: 640, height })
    const b = await boxes(short)
    await short.screenshot({ path: join(SHOTS, `narrow-${height}.png`) })
    const at = `640x${height}`
    if (b.tree.y + b.tree.h > b.status.y + 0.5) fail(`${at}: the tree runs under the status line: ${fmt(b)}`)
    if (b.stage.h < 160) fail(`${at}: the stage is ${b.stage.h}px high, need 160 or more: ${fmt(b)}`)
    if (overlap(b.key, b.tree)) fail(`${at}: the key and the tree overlap: ${fmt(b)}`)
    await short.close()
  }
  console.log('  ok: at 640x500 and 640x400 the rows fit above the status line')

  const wide = await open({ width: 1280, height: 800 })
  const w = await boxes(wide)
  await wide.screenshot({ path: join(SHOTS, 'wide.png') })
  const inside = w.key.x >= w.stage.x && w.key.y >= w.stage.y && w.key.x + w.key.w <= w.stage.x + w.stage.w && w.key.y + w.key.h <= w.stage.y + w.stage.h
  if (!inside) fail(`wide: the key is not inside the stage: ${fmt(w)}`)
  await wide.close()
  console.log('  ok: at 1280 px the key is inside the stage')

  const snap = await socketPost(bridge.socket, '/snapshot', { ...fixture(), session: { ...fixture().session, depthLimit: 1 } })
  if (snap.status !== 204) fail(`snapshot post gave ${snap.status}`)
  const pc = JSON.parse((await socketPost(bridge.socket, '/pair-code')).text)
  const live = await browser.newPage({ viewport: { width: 640, height: 800 } })
  watch(live, 'C live')
  await live.goto(`http://127.0.0.1:${bridge.port}/#pair=${pc.code}`)
  await live.waitForSelector('#key .key-note', { timeout: 20_000 })
  const colors = await live.evaluate(() => ({
    note: getComputedStyle(document.querySelector('#key .key-note')).color,
    dim: (() => {
      const s = document.createElement('span')
      s.style.color = 'var(--dim)'
      document.body.append(s)
      const c = getComputedStyle(s).color
      s.remove()
      return c
    })(),
  }))
  await live.screenshot({ path: join(SHOTS, 'depth.png') })
  if (colors.note !== colors.dim) fail(`the depth note is ${colors.note}, need the dim color ${colors.dim}`)
  const fold = await live.evaluate(() => {
    const key = document.querySelector('#key').getBoundingClientRect()
    const note = document.querySelector('#key .key-note').getBoundingClientRect()
    return { keyBottom: key.bottom, noteBottom: note.bottom }
  })
  if (fold.noteBottom > fold.keyBottom) fail(`640x800: the depth note is under the fold of the key: ${fmt(fold)}`)
  await live.close()
  console.log('  ok: the depth note uses the dim color and shows without a scroll')
}

async function main() {
  console.log('Build')
  const b = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' })
  if (b.status !== 0) fail('npm run build failed')
  const bridge = await startBridge()
  const browser = await chromium.launch({ headless: true, args: GL_ARGS })
  cleanups.push(() => browser.close())
  await partA(browser, bridge)
  await partB(browser, bridge)
  await partC(browser, bridge)
  if (errors.length) fail(`browser errors:\n${errors.join('\n')}`)
}

let code = 0
try {
  await main()
  console.log('smoke ok')
} catch (e) {
  console.error(`smoke FAILED: ${e.message}`)
  if (errors.length) console.error(errors.join('\n'))
  code = 1
} finally {
  for (const fn of cleanups.reverse()) {
    try {
      await fn()
    } catch {}
  }
}
process.exit(code)
