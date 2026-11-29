// The agent tree. Rows nest like the orbits. A render updates rows in place, so focus stays.
import type { AgentRow, Snapshot } from '../../../plugin/contract/snapshot'
import { fmtAge, fmtEffort, fmtPct, fmtTokens, modelText } from './format'

type State = {
  ul: HTMLUListElement
  rows: Map<string, HTMLLIElement>
  onSelect: (id: string) => void
}
const states = new WeakMap<HTMLElement, State>()

function field(cls: string): HTMLSpanElement {
  const s = document.createElement('span')
  s.className = cls
  return s
}

function makeRow(id: string): HTMLLIElement {
  const li = document.createElement('li')
  li.setAttribute('role', 'treeitem')
  li.dataset.id = id
  const line = document.createElement('div')
  line.className = 'row'
  for (const c of ['name', 'model', 'effort', 'tokens', 'age', 'status', 'label']) line.append(field(c))
  const group = document.createElement('ul')
  group.setAttribute('role', 'group')
  li.append(line, group)
  return li
}

function setText(el: Element | undefined, text: string): void {
  if (el && el.textContent !== text) el.textContent = text
}

function updateRow(li: HTMLLIElement, a: AgentRow, now: number): void {
  const f = li.firstElementChild!.children
  const end = a.endedAt ?? now
  setText(f[0], a.name)
  setText(f[1], modelText(a.model))
  setText(f[2], fmtEffort(a.effort))
  setText(f[3], `${fmtTokens(a.tokens)} / ${fmtTokens(a.window)} (${fmtPct(a.tokens, a.window)})`)
  setText(f[4], fmtAge(end - a.start))
  setText(f[5], a.status)
  setText(f[6], a.label)
  li.dataset.status = a.status
}

function visibleRows(ul: HTMLElement): HTMLLIElement[] {
  return [...ul.querySelectorAll<HTMLLIElement>('li[role="treeitem"]')]
}

function attach(root: HTMLElement, st: State): void {
  st.ul.addEventListener('keydown', (e) => {
    const li = (e.target as Element).closest<HTMLLIElement>('li[role="treeitem"]')
    if (!li) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      st.onSelect(li.dataset.id!)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const all = visibleRows(st.ul)
    const next =
      e.key === 'Home' ? all[0] : e.key === 'End' ? all[all.length - 1] : all[all.indexOf(li) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) {
      for (const r of all) r.tabIndex = r === next ? 0 : -1
      next.focus()
    }
  })
  st.ul.addEventListener('click', (e) => {
    const li = (e.target as Element).closest<HTMLLIElement>('li[role="treeitem"]')
    if (li) st.onSelect(li.dataset.id!)
  })
  root.replaceChildren(st.ul)
}

export function renderTree(
  root: HTMLElement,
  s: Snapshot,
  selectedId: string | null,
  onSelect: (id: string) => void,
  /** The page clock in ms, so ages move each second and agree with the labels. */
  now: number = s.t,
): void {
  let st = states.get(root)
  if (!st) {
    const ul = document.createElement('ul')
    ul.setAttribute('role', 'tree')
    ul.setAttribute('aria-label', 'Agents')
    st = { ul, rows: new Map(), onSelect }
    states.set(root, st)
    attach(root, st)
  }
  st.onSelect = onSelect

  // An agent whose parent is not in the snapshot becomes a root.
  const ids = new Set(s.agents.map((a) => a.id))
  const kids = new Map<string | null, AgentRow[]>()
  for (const a of s.agents) {
    const key = a.parentId !== null && ids.has(a.parentId) && a.parentId !== a.id ? a.parentId : null
    const list = kids.get(key)
    if (list) list.push(a)
    else kids.set(key, [a])
  }

  // Remove the rows of departed agents first, so a row that stays is not moved.
  // If the focused row goes, pick its neighbor: the next row, else the previous, else the parent.
  const before = visibleRows(st.ul)
  let focusRow = before.find((r) => r === document.activeElement) ?? null
  if (focusRow && !ids.has(focusRow.dataset.id!)) {
    const keep = (r: HTMLLIElement) => ids.has(r.dataset.id!)
    const i = before.indexOf(focusRow)
    const parent = focusRow.parentElement?.closest<HTMLLIElement>('li[role="treeitem"]') ?? null
    focusRow =
      before.slice(i + 1).find(keep) ?? before.slice(0, i).reverse().find(keep) ?? (parent && keep(parent) ? parent : null)
  }
  for (const [id, li] of st.rows) {
    if (!ids.has(id)) {
      li.remove()
      st.rows.delete(id)
    }
  }

  const seen = new Set<string>()
  const place = (ul: HTMLElement, list: AgentRow[]) => {
    list.forEach((a, i) => {
      if (seen.has(a.id)) return
      seen.add(a.id)
      let li = st.rows.get(a.id)
      if (!li) {
        li = makeRow(a.id)
        st.rows.set(a.id, li)
      }
      updateRow(li, a, now)
      if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] ?? null)
      li.setAttribute('aria-selected', String(a.id === selectedId))
      place(li.lastElementChild as HTMLElement, kids.get(a.id) ?? [])
    })
    while (ul.children.length > list.filter((a) => seen.has(a.id)).length) ul.lastElementChild!.remove()
  }
  place(st.ul, kids.get(null) ?? [])

  for (const [id, li] of st.rows) {
    if (!seen.has(id)) {
      li.remove()
      st.rows.delete(id)
    }
  }

  // Put focus back on the remembered row, but only if it is not focused already.
  if (focusRow && focusRow.isConnected && document.activeElement !== focusRow) focusRow.focus({ preventScroll: true })

  // One tab stop: the focused row, else the selected row, else the first row.
  const rows = visibleRows(st.ul)
  const focused = rows.find((r) => r === document.activeElement)
  const stop = focused ?? rows.find((r) => r.dataset.id === selectedId) ?? rows[0]
  for (const r of rows) r.tabIndex = r === stop ? 0 : -1
}
