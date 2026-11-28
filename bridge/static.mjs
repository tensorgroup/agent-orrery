// Load the built web files into memory one time.
// Requests read only this map, so no request path reaches the disk.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

export function loadStatic(dir) {
  const files = new Map()
  let top
  try {
    top = statSync(dir)
  } catch {
    return files
  }
  if (!top.isDirectory()) return files

  function walk(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        const urlPath = '/' + relative(dir, full).split(sep).join('/')
        const type = TYPES[extname(entry.name).toLowerCase()] ?? 'application/octet-stream'
        files.set(urlPath, { type, body: readFileSync(full) })
      }
    }
  }
  walk(dir)

  const index = files.get('/index.html')
  if (index) files.set('/', index)
  return files
}
