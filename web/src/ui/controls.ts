// The view controls: speed buttons and "Fit".

export const SPEEDS = [0.25, 1, 4, 16] as const

export type ControlsOpts = {
  speed: number
  onSpeed(s: number): void
  onFit(): void
}

function button(text: string, title: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = text
  b.title = title
  return b
}

const speedText = (s: number): string => `${s}×`

/** Put the controls in el. A second call replaces them. */
export function renderControls(el: HTMLElement, opts: ControlsOpts): void {
  const group = document.createElement('div')
  group.className = 'speeds'
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', 'Orbit speed')
  const buttons = SPEEDS.map((s) => {
    const b = button(speedText(s), `Orbit speed ${speedText(s)}`)
    b.dataset.speed = String(s)
    b.setAttribute('aria-pressed', String(s === opts.speed))
    b.addEventListener('click', () => {
      for (const o of buttons) o.setAttribute('aria-pressed', String(o === b))
      opts.onSpeed(s)
    })
    return b
  })
  group.append(...buttons)
  const fit = button('Fit', 'Show all bodies')
  fit.className = 'fit'
  fit.addEventListener('click', () => opts.onFit())
  el.replaceChildren(group, fit)
}
