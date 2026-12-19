// The one place that sets up pdf.js. The legacy build brings its own copies of very new
// JavaScript features, which many current browsers lack. It also runs in Node, for the tests.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

/** Where pdf.js finds the files it needs for some PDFs (see libraryFiles in vite.config.ts). */
export let assetUrls: { cMapUrl?: string; iccUrl?: string; standardFontDataUrl?: string; wasmUrl?: string } = {}

if (typeof document !== 'undefined') {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href
  const dir = (name: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${name}/`, location.href).href
  assetUrls = { cMapUrl: dir('cmaps'), iccUrl: dir('iccs'), standardFontDataUrl: dir('standard_fonts'), wasmUrl: dir('wasm') }
}

export { pdfjs }
