import { defineConfig } from 'vite'

// The bridge serves web/dist from one fixed map, so asset paths stay relative.
export default defineConfig({
  base: './',
  build: { outDir: '../plugin/web/dist', emptyOutDir: true },
})
