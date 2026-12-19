import { createReadStream, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultClientConditions } from 'vite'
import { defineConfig, type Plugin } from 'vitest/config'
import react from '@vitejs/plugin-react'

/** Files that libraries fetch by name at run time, by the path the app serves them at. */
function libraryFiles(): Map<string, string> {
  const files = new Map<string, string>()
  const add = (to: string, from: string, names = readdirSync(join(import.meta.dirname, 'node_modules', from))) => {
    for (const name of names) files.set(`${to}/${name}`, join(import.meta.dirname, 'node_modules', from, name))
  }
  // pdf.js: character maps, fallback fonts and image decoders, for the PDFs that need them.
  for (const dir of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) add(`pdfjs/${dir}`, `pdfjs-dist/${dir}`)
  // onnxruntime, which runs the Kokoro voices: fetched when a Kokoro engine starts.
  add('ort', 'onnxruntime-web/dist', ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'])
  // Tesseract, which recognises the text of scanned pages: fetched when there is one.
  add('scan', 'tesseract.js/dist', ['worker.min.js'])
  add('scan', 'tesseract.js-core', ['', '-simd', '-relaxedsimd'].map((kind) => `tesseract-core${kind}-lstm.wasm.js`))
  add('scan', '@tesseract.js-data/eng/4.0.0_best_int', ['eng.traineddata.gz'])
  return files
}

/** Serves those files from the app itself, so that nothing comes from a CDN. */
function selfHosted(): Plugin {
  const files = libraryFiles()
  return {
    name: 'self-hosted-files',
    configureServer(server) {
      server.middlewares.use(server.config.base, (req, res, next) => {
        const path = (req.url ?? '').split('?')[0].slice(1)
        const file = files.get(path)
        if (!file) return next()
        if (path.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm')
        if (/\.m?js$/.test(path)) res.setHeader('Content-Type', 'text/javascript')
        createReadStream(file).on('error', next).pipe(res)
      })
    },
    async generateBundle() {
      for (const [fileName, file] of files) this.emitFile({ type: 'asset', fileName, source: await readFile(file) })
    },
  }
}

export default defineConfig({
  base: '/pdf-narrator/',
  plugins: [react(), selfHosted()],
  // Without this, onnxruntime adds its 21 MB .wasm file to the build a second time.
  resolve: { conditions: [...defaultClientConditions, 'onnxruntime-web-use-extern-wasm'] },
  worker: { format: 'es' },
  // Found only when a worker starts, which would make the dev server reload the page.
  optimizeDeps: { include: ['tesseract.js', 'kokoro-js', '@huggingface/transformers'] },
  build: {
    // pdf.js changes rarely, so returning visitors keep it cached when the app is updated.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'pdfjs', test: /node_modules\/pdfjs-dist/ }] } } },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
})
