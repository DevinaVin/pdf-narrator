// The one place that sets up pdf.js. Tests alias 'pdfjs-dist' to the legacy
// build (see vite.config.ts), which runs in Node and finds its own worker.
import * as pdfjs from 'pdfjs-dist'

if (typeof document !== 'undefined') {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href
}

export { pdfjs }
