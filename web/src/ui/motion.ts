// Motion preferences. With reduced motion there are no flashes and the camera does not fly.

export type MotionPrefs = { reduced: boolean; orbitSpeed: number; flashes: boolean; cameraFly: boolean }

export const REDUCED_ORBIT_SPEED = 0.25

/** mq is window.matchMedia, or a stub in tests. */
export function motionPrefs(mq: (q: string) => { matches: boolean }): MotionPrefs {
  const reduced = mq('(prefers-reduced-motion: reduce)').matches
  return reduced
    ? { reduced, orbitSpeed: REDUCED_ORBIT_SPEED, flashes: false, cameraFly: false }
    : { reduced, orbitSpeed: 1, flashes: true, cameraFly: true }
}
