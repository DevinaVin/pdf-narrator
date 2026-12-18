import { createReadStream } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { defineConfig, type Plugin } from 'vitest/config'
import react from '@vitejs/plugin-react'

const PDFJS_DIRS = ['cmaps', 'iccs', 'standard_fonts', 'wasm']

/**
 * Serves pdf.js's character maps, fallback fonts and image decoders from the app itself, under
 * `pdfjs/`. pdf.js fetches them by file name, and only for PDFs that need them.
 */
function pdfjsAssets(): Plugin {
  const root = join(import.meta.dirname, 'node_modules/pdfjs-dist')
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use(`${server.config.base}pdfjs/`, (req, res, next) => {
        const [dir, file] = (req.url ?? '').split('?')[0].split('/').filter(Boolean)
        if (!PDFJS_DIRS.includes(dir) || !file) return next()
        if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm')
        if (file.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript')
        createReadStream(join(root, dir, basename(file))).on('error', () => next()).pipe(res)
      })
    },
    async generateBundle() {
      for (const dir of PDFJS_DIRS) {
        for (const file of await readdir(join(root, dir))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${file}`, source: await readFile(join(root, dir, file)) })
        }
      }
    },
  }
}

export default defineConfig({
  base: '/pdf-narrator/',
  plugins: [react(), pdfjsAssets()],
  build: {
    // pdf.js changes rarely, so returning visitors keep it cached when the app is updated.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'pdfjs', test: /node_modules\/pdfjs-dist/ }] } } },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    // Node cannot run the browser build of pdf.js; tests use the legacy build.
    alias: [{ find: /^pdfjs-dist$/, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' }],
  },
})
