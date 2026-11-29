// The key: what the surfaces, the gauge ring and the ticks mean. All text goes through textContent.

const SURFACES: readonly (readonly [string, string])[] = [
  ['Ice world', 'Haiku'],
  ['Ocean world', 'Sonnet'],
  ['Gas giant', 'Opus'],
  ['Crystal world', 'Fable'],
  ['Rocky world', 'other models'],
]

function el(tag: string, text: string, cls?: string): HTMLElement {
  const e = document.createElement(tag)
  e.textContent = text
  if (cls) e.className = cls
  return e
}

/** Put the key in root. A second call replaces it. */
export function renderKey(root: HTMLElement, depthLimit: number | null): void {
  const list = document.createElement('ul')
  for (const [name, model] of SURFACES) {
    const li = document.createElement('li')
    li.append(el('b', name), el('span', `: ${model}.`))
    list.append(li)
  }
  const ring = document.createElement('ul')
  ring.append(
    el('li', 'The ring shows how full the context is. It starts at the top and runs clockwise.'),
    el('li', 'A thick, pulsing ring means 80% or more. A dashed ring means the window is not known.'),
    el('li', 'One to five ticks on the ring show the effort: low, medium, high, xhigh, max.'),
    el('li', 'No ticks: the effort is not known.'),
    el('li', 'The trail behind a body grows with its run time.'),
    el('li', 'A dim body is waiting or idle.'),
  )
  // The depth note goes first, so a short key shows it without a scroll.
  const parts: HTMLElement[] = [list, ring]
  if (depthLimit === 1) parts.unshift(el('p', 'Nested agents are off, so no moons appear.', 'key-note'))
  const details = document.createElement('details')
  details.open = true
  details.append(el('summary', 'Key'), ...parts)
  root.replaceChildren(details)
}
