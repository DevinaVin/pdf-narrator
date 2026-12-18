import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/pdf-narrator/',
  plugins: [react()],
  test: {
    include: ['tests/unit/**/*.test.ts'],
    // Node cannot run the browser build of pdf.js; tests use the legacy build.
    alias: [{ find: /^pdfjs-dist$/, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' }],
  },
})
