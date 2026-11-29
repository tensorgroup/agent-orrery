// Frame-time check on a real GPU. Run it in a headed browser (a window opens briefly).
// (a) the overview of 20 bodies; (b) a close-up of the largest planet, at least 60% of the stage height.
// Usage: npm run frametime
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BRIDGE = join(ROOT, 'plugin', 'bridge', 'server.mjs')
const DIST = join(ROOT, 'plugin', 'web', 'dist')
const LIMIT_MS = 16.7
const MEASURE_MS = 10_000
const MIN_FILL = 0.6

const args = ['--disable-gpu-vsync', '--disable-frame-rate-limit']
if (process.platform === 'darwin') args.push('--use-angle=metal')

const cleanups = []
const errors = []

async function startBridge() {
  const dir = mkdtempSync(join(tmpdir(), 'orr-'))
  chmodSync(dir, 0o700)
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const child = spawn(process.execPath, [BRIDGE, '--socket', join(dir, 'b.sock'), '--dist', DIST], { stdio: ['pipe', 'pipe', 'pipe'] })
  cleanups.push(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  })
  child.stdin.write(JSON.stringify({ secret: randomBytes(32).toString('hex') }) + '\n')
  return new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error('bridge gave no ready line')), 10_000)
    child.stdout.on('data', (d) => {
      out += d
      const nl = out.indexOf('\n')
      if (nl >= 0) {
        clearTimeout(timer)
        resolve(JSON.parse(out.slice(0, nl)).port)
      }
    })
    child.on('exit', (code) => reject(new Error(`bridge exited ${code}`)))
  })
}

/** Delivered frame intervals over MEASURE_MS of real time, from requestAnimationFrame. */
function measure(page) {
  return page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const times = []
        const t0 = performance.now()
        const tick = (t) => {
          times.push(t)
          if (t - t0 < ms) requestAnimationFrame(tick)
          else resolve(times)
        }
        requestAnimationFrame(tick)
      }),
    MEASURE_MS,
  )
}

function stats(times) {
  const d = []
  for (let i = 1; i < times.length; i++) d.push(times[i] - times[i - 1])
  d.sort((a, b) => a - b)
  const q = (p) => d[Math.min(d.length - 1, Math.floor(p * d.length))]
  return { frames: d.length, median: q(0.5), p95: q(0.95) }
}

async function main() {
  const b = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' })
  if (b.status !== 0) throw new Error('npm run build failed')
  const port = await startBridge()
  // Use the Chromium that Playwright installed; else the installed Google Chrome.
  const browser = await chromium.launch({ headless: false, args }).catch(() => chromium.launch({ headless: false, args, channel: 'chrome' }))
  cleanups.push(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`http://127.0.0.1:${port}/?load=20&clock=fixed`)
  await page.waitForFunction(() => typeof window.__orrery === 'object', undefined, { timeout: 20_000 })
  await page.waitForTimeout(4000) // the bake queue finishes

  const results = {}
  results.overview = stats(await measure(page))

  // The largest planet on screen. Follow it with its tree row, then zoom with the wheel.
  const ids = ['b0', 'b1', 'b2', 'b3', 'b4']
  const radii = await page.evaluate((list) => list.map((id) => [id, window.__orrery.radius(id)]), ids)
  const [bigId] = radii.reduce((best, cur) => ((cur[1] ?? 0) > (best[1] ?? 0) ? cur : best))
  await page.locator(`#tree li[data-id="${bigId}"] > .row`).click()
  await page.waitForTimeout(2500)
  const box = await page.locator('#stage').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  let fill = 0
  for (let i = 0; i < 60; i++) {
    fill = (await page.evaluate((id) => window.__orrery.fill(id), bigId)) ?? 0
    if (fill >= MIN_FILL + 0.05) break
    await page.mouse.wheel(0, -120)
    await page.waitForTimeout(250)
  }
  await page.waitForTimeout(1500)
  fill = (await page.evaluate((id) => window.__orrery.fill(id), bigId)) ?? 0
  console.log(`close-up body ${bigId} fills ${(fill * 100).toFixed(0)}% of the stage height`)
  if (fill < MIN_FILL) throw new Error(`the close-up fills only ${(fill * 100).toFixed(0)}% (need ${MIN_FILL * 100}%)`)
  results.closeup = stats(await measure(page))

  let bad = false
  for (const [name, s] of Object.entries(results)) {
    const over = s.median > LIMIT_MS
    if (over) bad = true
    console.log(`${name}: ${s.frames} frames, median ${s.median.toFixed(2)} ms, p95 ${s.p95.toFixed(2)} ms ${over ? 'OVER' : 'ok'}`)
  }
  if (errors.length) throw new Error(`browser errors:\n${errors.join('\n')}`)
  return bad ? 1 : 0
}

let code = 1
try {
  code = await main()
} catch (e) {
  console.error(`frametime FAILED: ${e.message}`)
} finally {
  for (const fn of cleanups.reverse()) {
    try {
      await fn()
    } catch {}
  }
}
process.exit(code)
