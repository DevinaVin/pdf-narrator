import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { cleanupPages } from './cleanup'
import { extractPages } from './extract'
import { buildDocText } from './segment'
import type { DocText, RawPage } from './types'

export * from './types'
export { extractPages, PdfError, classifyError, type PdfErrorCode } from './extract'
export { cleanupPages } from './cleanup'
export { buildDocText, wordAt } from './segment'
export { isStart, movePlace, placeOf, refOf } from './place'

/** What is read of pages that were already extracted. */
export function textOf(pages: RawPage[], opts: { skipHeaders: boolean }): DocText {
  const { lines, skippedLines } = cleanupPages(pages, opts)
  const firstPending = pages.find((p) => p.pending)?.index
  return { ...buildDocText(lines, pages.length, skippedLines), ...(firstPending !== undefined && { firstPending }) }
}

export async function loadDocText(
  data: ArrayBuffer,
  opts: { password?: string; skipHeaders?: boolean; signal?: AbortSignal } = {},
): Promise<{ doc: PDFDocumentProxy; pages: RawPage[]; text: DocText }> {
  const { doc, pages } = await extractPages(data, opts)
  return { doc, pages, text: textOf(pages, { skipHeaders: opts.skipHeaders ?? true }) }
}
