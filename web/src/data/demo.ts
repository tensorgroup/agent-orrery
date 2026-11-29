// The demo source. It plays the demo snapshots with the same Source interface as the live bridge.
import { demoSnapshot } from '../../../plugin/sim/demo'
import type { Source } from './live'

export { createLoadFixture, demoSnapshot, DEMO_LOOP_MS, RESUME_GAP_S } from '../../../plugin/sim/demo'

type DemoOpts = { seed: number; now: () => number }

/**
 * The demo source. It reads time from opts.now, not from the wall clock.
 * It emits one snapshot for each whole demo second.
 */
export function createDemo(opts: DemoOpts): Source {
  const t0 = opts.now()
  return {
    subscribe(onSnapshot, onState) {
      onState('live')
      let last = -1
      const emit = () => {
        const sec = Math.max(0, Math.floor((opts.now() - t0) / 1000))
        if (sec === last) return
        last = sec
        onSnapshot(demoSnapshot(opts.seed, sec * 1000, t0))
      }
      emit()
      const timer = setInterval(emit, 100)
      return () => clearInterval(timer)
    },
  }
}

