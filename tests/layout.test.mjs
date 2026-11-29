// The marketplace copy of the plugin holds only plugin/. These checks keep that copy whole
// and free of an npm install. The plugin test kit has no file access, so they run here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PLUGIN = join(ROOT, 'plugin')
const SKIP = [join(PLUGIN, 'web', 'dist'), join(PLUGIN, '.claude-plugin', 'types')]
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

/** Every file under dir, except the skipped folders. */
function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (SKIP.includes(path)) continue
    if (entry.isDirectory()) out.push(...walk(path))
    else out.push(path)
  }
  return out
}

/** Static and dynamic import specifiers: `from '…'`, `import '…'` and `import('…')`. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*|new URL\(\s*)(['"])([^'"\n]+)\1/g

function specifiers(path) {
  const text = readFileSync(path, 'utf8')
  return [...text.matchAll(SPECIFIER)].map((m) => m[2])
}

/** String values in a JSON file that are relative paths, such as hooks.json modules. */
function jsonPaths(value) {
  if (typeof value === 'string') return /^\.\.?\//.test(value) ? [value] : []
  if (Array.isArray(value)) return value.flatMap(jsonPaths)
  if (value && typeof value === 'object') return Object.values(value).flatMap(jsonPaths)
  return []
}

const inside = (target) => target === PLUGIN || target.startsWith(PLUGIN + sep)

test('plugin/ holds no package manifest or lockfile', () => {
  for (const name of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'bun.lock']) {
    assert.equal(existsSync(join(PLUGIN, name)), false, `plugin/${name} must not exist`)
  }
})

test('no plugin file resolves a path outside plugin/', () => {
  const escapes = []
  let checked = 0
  for (const file of walk(PLUGIN)) {
    let refs
    if (/\.(tsx?|mjs)$/.test(file)) refs = specifiers(file)
    else if (file.endsWith('.json')) refs = jsonPaths(readJson(file))
    else continue
    for (const ref of refs) {
      if (!ref.startsWith('.')) continue // bare specifiers (claude-code, node:*) are allowed
      checked++
      if (!inside(resolve(dirname(file), ref))) escapes.push(`${relative(ROOT, file)}: ${ref}`)
    }
  }
  assert.ok(checked > 0, 'the scan found no relative paths, so it checks nothing')
  assert.deepEqual(escapes, [])
})

test('the built page is in plugin/web/dist', () => {
  assert.ok(existsSync(join(PLUGIN, 'web', 'dist', 'index.html')))
})

test('every version field equals the plugin manifest version', () => {
  const version = readJson(join(PLUGIN, '.claude-plugin', 'plugin.json')).version
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const pkg = readJson(join(ROOT, 'package.json'))
  const lock = readJson(join(ROOT, 'package-lock.json'))
  const market = readJson(join(ROOT, '.claude-plugin', 'marketplace.json'))
  assert.deepEqual(
    {
      'package.json': pkg.version,
      'package-lock.json version': lock.version,
      'package-lock.json packages[""].version': lock.packages[''].version,
      'marketplace.json plugins[0].version': market.plugins[0].version,
    },
    {
      'package.json': version,
      'package-lock.json version': version,
      'package-lock.json packages[""].version': version,
      'marketplace.json plugins[0].version': version,
    },
  )
})

test('the marketplace points at ./plugin', () => {
  const market = readJson(join(ROOT, '.claude-plugin', 'marketplace.json'))
  assert.equal(market.plugins[0].source, './plugin')
})
