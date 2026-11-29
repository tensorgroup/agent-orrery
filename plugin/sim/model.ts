// Model family and effort level of an agent row. The web page and the terminal pane read them the same way.

export type Family = 'haiku' | 'sonnet' | 'opus' | 'fable' | 'other'
export type EffortLevel = 0 | 1 | 2 | 3 | 4 | 5

/** The family of a model id, by substring. An unknown or null model is 'other'. */
export function familyOf(model: string | null): Family {
  const m = (model ?? '').toLowerCase()
  for (const f of ['haiku', 'sonnet', 'opus', 'fable'] as const) if (m.includes(f)) return f
  return 'other'
}

const LEVELS: Record<string, EffortLevel> = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }

/** low 1 … max 5. A number, null or an unknown name is 0 (medium clouds). */
export function effortLevel(e: string | number | null): EffortLevel {
  return typeof e === 'string' ? (LEVELS[e.toLowerCase()] ?? 0) : 0
}
