// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptySession, type AgentRow, type Snapshot } from '../../../plugin/contract/snapshot'
import { renderTree } from '../../src/ui/tree'

function row(id: string, parentId: string | null, extra: Partial<AgentRow> = {}): AgentRow {
  return {
    id, parentId, name: id, label: '', model: 'claude-sonnet-5-5', effort: 'high',
    tokens: 12_300, window: 200_000, start: 0, endedAt: null, status: 'running', ...extra,
  }
}
function snap(agents: AgentRow[]): Snapshot {
  return { ...emptySession(60_000), agents }
}

afterEach(() => {
  document.body.replaceChildren()
})

function mount() {
  const root = document.createElement('div')
  document.body.append(root)
  return root
}

describe('renderTree', () => {
  it('renders markup in labels as text', () => {
    const root = mount()
    renderTree(root, snap([row('main', null, { label: '<img src=x onerror=alert(1)>', name: '<b>x</b>' })]), null, () => {})
    expect(root.querySelector('img')).toBeNull()
    expect(root.querySelector('b')).toBeNull()
    expect(root.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(root.textContent).toContain('<b>x</b>')
  })

  it('shows model, tokens, percent, age and status', () => {
    const root = mount()
    renderTree(root, snap([row('main', null)]), null, () => {})
    const t = root.textContent ?? ''
    expect(t).toContain('Sonnet 5.5')
    expect(t).toContain('high')
    expect(t).toContain('12.3k / 200k (6%)')
    expect(t).toContain('1m')
    expect(t).toContain('running')
  })

  it('shows the full model id in the row', () => {
    const root = mount()
    renderTree(root, snap([row('main', null, { model: 'us.anthropic.claude-opus-5-5-v1:0' })]), null, () => {})
    expect(root.querySelector('.model')!.textContent).toBe('Opus 5.5 (us.anthropic.claude-opus-5-5-v1:0)')
  })

  it('ages from the page clock when one is given', () => {
    const root = mount()
    renderTree(root, snap([row('main', null)]), null, () => {}, 185_000)
    expect(root.querySelector('.age')!.textContent).toBe('3m')
    renderTree(root, snap([row('main', null)]), null, () => {})
    expect(root.querySelector('.age')!.textContent).toBe('1m')
  })

  it('nests moons under planets', () => {
    const root = mount()
    renderTree(root, snap([row('main', null), row('p1', 'main'), row('m1', 'p1')]), null, () => {})
    expect(root.querySelector('ul[role="tree"]')).not.toBeNull()
    const m1 = root.querySelector('li[data-id="m1"]')!
    expect(m1.parentElement?.closest('li')?.getAttribute('data-id')).toBe('p1')
    expect(root.querySelector('li[data-id="p1"]')!.parentElement?.closest('li')?.getAttribute('data-id')).toBe('main')
    expect(root.querySelectorAll('[role="treeitem"]')).toHaveLength(3)
  })

  it('Enter on a row calls onSelect', () => {
    const root = mount()
    const onSelect = vi.fn()
    renderTree(root, snap([row('main', null), row('p1', 'main')]), null, onSelect)
    const li = root.querySelector<HTMLElement>('li[data-id="p1"]')!
    li.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onSelect).toHaveBeenCalledWith('p1')
  })

  it('arrow keys move focus through the rows', () => {
    const root = mount()
    renderTree(root, snap([row('main', null), row('p1', 'main'), row('p2', 'main')]), null, () => {})
    const main = root.querySelector<HTMLElement>('li[data-id="main"]')!
    main.focus()
    main.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-id')).toBe('p1')
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-id')).toBe('p2')
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-id')).toBe('p1')
  })

  it('a re-render keeps focus on the same row', () => {
    const root = mount()
    const s1 = snap([row('main', null), row('p1', 'main'), row('p2', 'main')])
    renderTree(root, s1, null, () => {})
    const li = root.querySelector<HTMLElement>('li[data-id="p1"]')!
    li.focus()
    renderTree(root, snap([row('main', null), row('p1', 'main', { tokens: 99_000 }), row('p2', 'main')]), 'p1', () => {})
    expect(document.activeElement).toBe(li)
    expect(root.querySelector('li[data-id="p1"]')).toBe(li)
    expect(li.textContent).toContain('99k')
    expect(li.getAttribute('aria-selected')).toBe('true')
  })

  it('removes rows for agents that left', () => {
    const root = mount()
    renderTree(root, snap([row('main', null), row('p1', 'main')]), null, () => {})
    renderTree(root, snap([row('main', null)]), null, () => {})
    expect(root.querySelector('li[data-id="p1"]')).toBeNull()
  })

  it('shows an empty tree for an empty session', () => {
    const root = mount()
    renderTree(root, emptySession(1), null, () => {})
    expect(root.querySelectorAll('li')).toHaveLength(0)
  })

  it('focused row keeps focus when an earlier sibling drops', () => {
    const root = mount()
    renderTree(root, snap([row('main', null), row('p1', 'main'), row('p2', 'main')]), null, () => {})
    const p2 = root.querySelector<HTMLLIElement>('li[data-id="p2"]')!
    p2.focus()
    expect(document.activeElement).toBe(p2)
    const spy = vi.spyOn(HTMLElement.prototype, 'insertBefore')
    renderTree(root, snap([row('main', null), row('p2', 'main')]), null, () => {})
    const moved = spy.mock.calls.some((c) => c[0] === p2)
    spy.mockRestore()
    expect(moved).toBe(false)
    expect(document.activeElement).toBe(p2)
  })

  it('focus moves to a neighbor when the focused row drops', () => {
    const root = mount()
    renderTree(root, snap([row('main', null), row('p1', 'main'), row('p2', 'main')]), null, () => {})
    root.querySelector<HTMLLIElement>('li[data-id="p1"]')!.focus()
    renderTree(root, snap([row('main', null), row('p2', 'main')]), null, () => {})
    expect((document.activeElement as HTMLElement).dataset.id).toBe('p2')
    // No next row: focus goes to the previous row.
    renderTree(root, snap([row('main', null), row('p2', 'main'), row('p3', 'main')]), null, () => {})
    root.querySelector<HTMLLIElement>('li[data-id="p3"]')!.focus()
    renderTree(root, snap([row('main', null), row('p2', 'main')]), null, () => {})
    expect((document.activeElement as HTMLElement).dataset.id).toBe('p2')
    // Only the parent is left.
    renderTree(root, snap([row('main', null)]), null, () => {})
    expect((document.activeElement as HTMLElement).dataset.id).toBe('main')
  })

  it('redraw keeps the tab stop on the focused row', () => {
    const root = mount()
    const data = snap([row('main', null), row('p1', 'main'), row('p2', 'main')])
    renderTree(root, data, 'p1', () => {})
    const p1 = root.querySelector<HTMLLIElement>('li[data-id="p1"]')!
    const p2 = root.querySelector<HTMLLIElement>('li[data-id="p2"]')!
    p2.focus()
    renderTree(root, data, 'p1', () => {})
    expect(p2.tabIndex).toBe(0)
    expect(p1.tabIndex).toBe(-1)
  })

  it('End and Home move focus and the tab stop', () => {
    const root = mount()
    renderTree(root, snap([row('main', null), row('p1', 'main'), row('p2', 'main')]), null, () => {})
    const main = root.querySelector<HTMLLIElement>('li[data-id="main"]')!
    const last = root.querySelector<HTMLLIElement>('li[data-id="p2"]')!
    main.focus()
    main.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(last)
    expect(last.tabIndex).toBe(0)
    expect(main.tabIndex).toBe(-1)
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(main)
    expect(main.tabIndex).toBe(0)
    expect(last.tabIndex).toBe(-1)
  })
})
