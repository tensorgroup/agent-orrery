import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { emptySession, type AgentRow } from '../../../plugin/contract/snapshot'
import { pickBody, type PickRaycaster } from '../../src/render/pick'
import { applySnapshot, createWorld } from '../../../plugin/sim/system'

function row(id: string, parentId: string | null): AgentRow {
  return {
    id, parentId, name: id, label: '', model: 'claude-sonnet-5-5', effort: 'high',
    tokens: 50_000, window: 200_000, start: 0, endedAt: null, status: 'running',
  }
}

function mesh(id: string): THREE.Mesh {
  const m = new THREE.Mesh()
  m.userData.bodyId = id
  return m
}

/** A fake raycaster that returns fixed hits in a fixed order. */
function fakeRaycaster(hits: { distance: number; object: THREE.Object3D }[]) {
  const calls: { x: number; y: number }[] = []
  const rc: PickRaycaster = {
    setFromCamera(ndc) {
      calls.push({ x: ndc.x, y: ndc.y })
    },
    intersectObjects() {
      return hits
    },
  }
  return { rc, calls }
}

describe('pickBody', () => {
  const world = createWorld()
  applySnapshot(world, { ...emptySession(0), agents: [row('main', null), row('a', 'main'), row('b', 'main')] })
  const a = mesh('a')
  const b = mesh('b')
  const sun = mesh('main')
  const pickables = new Map<string, THREE.Object3D>([['main', sun], ['a', a], ['b', b]])
  const camera = new THREE.PerspectiveCamera()

  it('pickBody returns the nearest hit', () => {
    const { rc, calls } = fakeRaycaster([
      { distance: 30, object: a },
      { distance: 12, object: b },
      { distance: 20, object: sun },
    ])
    expect(pickBody({ camera, raycaster: rc, pickables }, world, 0.25, -0.5)).toBe('b')
    expect(calls).toEqual([{ x: 0.25, y: -0.5 }])
  })

  it('returns null when nothing is hit', () => {
    const { rc } = fakeRaycaster([])
    expect(pickBody({ camera, raycaster: rc, pickables }, world, 0, 0)).toBeNull()
  })

  it('skips hidden objects and bodies that are not in the world', () => {
    const ghost = mesh('ghost')
    const hiddenB = mesh('b')
    hiddenB.visible = false
    const { rc } = fakeRaycaster([
      { distance: 1, object: ghost },
      { distance: 2, object: hiddenB },
      { distance: 5, object: a },
    ])
    expect(pickBody({ camera, raycaster: rc, pickables }, world, 0, 0)).toBe('a')
  })
})
