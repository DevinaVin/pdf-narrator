import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { cleanupPages } from './cleanup'
import { extractPages } from './extract'
import { buildDocText } from './segment'
import type { DocText, RawPage } from './types'

export * from './types'
export { extractPages, PdfError, classifyError, type PdfErrorCode } from './extract'
export { cleanupPages } from './cleanup'
export { buildDocText, wordAt } from './segment'

export async function loadDocText(
  data: ArrayBuffer,
  opts: { password?: string; skipHeaders?: boolean; signal?: AbortSignal } = {},
): Promise<{ doc: PDFDocumentProxy; pages: RawPage[]; text: DocText }> {
  const { doc, pages } = await extractPages(data, opts)
  const { lines, skippedLines } = cleanupPages(pages, { skipHeaders: opts.skipHeaders ?? true })
  return { doc, pages, text: buildDocText(lines, pages.length, skippedLines) }
}
