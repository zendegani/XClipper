import type { Document } from '../ast/types';
import type { PdfPrintResponse } from '../types/messages';
import { renderPdfFragment } from '../ast/render-pdf-html';
import { buildFilename } from '../shared/post-process';
import { loadSettings } from '../shared/settings';
import { extract } from './extract';
import { waitForArticle } from './wait';

export interface ExportPdfOptions {
  includeEngagement?: boolean;
}

// PDF export delegates to background, which opens a print-preview tab in
// extension origin and triggers window.print(). Chrome's native print
// engine produces selectable text, clickable links, real Unicode + emoji,
// and pagination — none of which the prior jsPDF / html2canvas paths
// could deliver without effectively building a layout engine. See
// ADR 0001 → "Renderer decisions".
export async function exportPdf(doc: Document, filenameBase: string, opts: ExportPdfOptions = {}): Promise<void> {
  const html = renderPdfFragment(doc, { includeEngagement: opts.includeEngagement });
  const resp = (await chrome.runtime.sendMessage({
    action: 'PDF_PRINT_REQUEST',
    html,
    filenameBase,
  })) as PdfPrintResponse | undefined;
  if (!resp?.success) {
    throw new Error(resp?.error || 'PDF print failed');
  }
}

export async function runPdfExport(): Promise<void> {
  await waitForArticle();
  const settings = await loadSettings();
  const includeEngagement = settings.inlineStats;
  const response = await extract({ includeMetadata: includeEngagement });
  if (!response.success || !response.data || !response.data.body) {
    throw new Error(response.error || 'PDF export: extraction failed');
  }
  const filename = buildFilename(response.data).replace(/\.md$/i, '');
  await exportPdf(response.data.body, filename, { includeEngagement });
}
