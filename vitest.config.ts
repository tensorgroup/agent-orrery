import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['web/test/**/*.spec.ts'],
    // The web specs come in a later task. Until then, an empty run must pass.
    passWithNoTests: true,
  },
})
