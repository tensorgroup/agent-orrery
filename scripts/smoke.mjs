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

async function main() {
  console.log('Build')
  const b = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' })
  if (b.status !== 0) fail('npm run build failed')
  const bridge = await startBridge()
  const browser = await chromium.launch({ headless: true, args: GL_ARGS })
  cleanups.push(() => browser.close())
  await partA(browser, bridge)
  await partB(browser, bridge)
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
