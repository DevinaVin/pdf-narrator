// The one place that sets up pdf.js. Tests alias 'pdfjs-dist' to the legacy
// build (see vite.config.ts), which runs in Node and finds its own worker.
import * as pdfjs from 'pdfjs-dist'

/** Where pdf.js finds the files it needs for some PDFs (see pdfjsAssets in vite.config.ts). */
export let assetUrls: { cMapUrl?: string; iccUrl?: string; standardFontDataUrl?: string; wasmUrl?: string } = {}

if (typeof document !== 'undefined') {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href
  const dir = (name: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${name}/`, location.href).href
  assetUrls = { cMapUrl: dir('cmaps'), iccUrl: dir('iccs'), standardFontDataUrl: dir('standard_fonts'), wasmUrl: dir('wasm') }
}

export { pdfjs }
