export type Spring = { x: number; v: number }

/** Step a critically damped spring with the exact closed form. Any dt is safe. */
export function stepSpring(s: Spring, target: number, dt: number, omega: number): Spring {
  const d = s.x - target
  const k = s.v + omega * d
  const f = Math.exp(-omega * dt)
  return { x: target + (d + k * dt) * f, v: (s.v - omega * k * dt) * f }
}
