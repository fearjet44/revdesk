import { defineConfig } from 'vite'

// One-file Node bundle of `cli/revdesk.ts` (dependencies inlined) for hosted
// container operations (`revdesk hosted verify`, `stage`, `status`, etc.).
// `npm run build:server` emits both `dist-server/server.mjs` and `dist-server/cli.mjs`.
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'cli/revdesk.ts',
    outDir: 'dist-server',
    emptyOutDir: false,
    target: 'node20',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'cli.mjs' } },
  },
  ssr: { noExternal: true },
})
