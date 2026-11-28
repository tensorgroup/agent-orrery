// One queue for all surface bakes. A bake is slow, so the page does at most one bake per frame.
// This file has no renderer code, so the tests can read it.

export type BakeQueue = {
  /** Add a job for this key. A key that already waits keeps its first job. */
  request(key: string, job: () => void): void
  pending(key: string): boolean
  cancel(key: string): void
  /** Run the oldest job, if there is one. Call it once per frame. */
  tick(): void
  clear(): void
}

export function createBakeQueue(): BakeQueue {
  const jobs = new Map<string, () => void>() // a Map keeps the insertion order
  return {
    request(key, job) {
      if (!jobs.has(key)) jobs.set(key, job)
    },
    pending: (key) => jobs.has(key),
    cancel(key) {
      jobs.delete(key)
    },
    tick() {
      const first = jobs.entries().next()
      if (first.done) return
      const [key, job] = first.value
      jobs.delete(key)
      job()
    },
    clear() {
      jobs.clear()
    },
  }
}
