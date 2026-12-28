import { loadSettings } from '../shared/settings';
import type { Delivery, DeliverySpec } from '../shared/single-export';
import { recordExport } from '../shared/review-prompt';
import { runFullTextExtract } from './full-text';
import { waitForArticle } from './wait';
import { extract } from './extract';
import { runPdfExport } from './pdf-export';
import {
  deliverSingleExport,
  localize,
  showInPlaceToast,
} from './delivery';
import { isScrollWorkerHash, runScrollWorker } from './scroll-worker';
import { createPopupHandoff } from './popup-handoff';

export { extract } from './extract';

// ─── Message Listener ───────────────────────────────────────────────

chrome.runtime.onMessage.addListener((_message, _sender, sendResponse) => {
  if (_message.action === 'EXPORT_PDF') {
    runPdfExport().then(
      () => sendResponse({ success: true }),
      (err: unknown) => sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  }
  return false;
});

// ─── Auto-extract bootstrap (#xclipper=download | #xclipper=copy) ───
// Triggered when the page is opened from the inline button or context menu.

// `copy-txt` precedes `copy` in the alternations so the longer token isn't
// captured/stripped as a bare `copy`.
const AUTO_MARKER_RE = /[#&]xclipper=(copy-txt|download|copy|obsidian|pdf|txt|html|json|csv|1)/;
const AUTO_SINGLE_MARKER_RE = /[#&]xclipper_single=1/;
const AUTO_MARKER_STRIP_RE = /[#&]xclipper(?:_single)?=(?:copy-txt|download|copy|obsidian|pdf|txt|html|json|csv|1)/g;

// Strip the marker from the URL so refreshes don't re-trigger the export.
function stripAutoMarker(): void {
  try {
    const cleanHash = window.location.hash.replace(AUTO_MARKER_STRIP_RE, '').replace(/^#$/, '');
    history.replaceState(null, '', window.location.pathname + window.location.search + (cleanHash || ''));
  } catch {
    // history API may be unavailable in some contexts; ignore
  }
}

let autoExtractInFlight = false;

async function autoExtract(
  spec: DeliverySpec,
  opts: { allowClose?: boolean; singleTweet?: boolean } = {}
): Promise<void> {
  if (autoExtractInFlight) return;
  autoExtractInFlight = true;
  try {
    await runAutoExtract(spec, opts);
  } finally {
    autoExtractInFlight = false;
  }
}

async function runAutoExtract(
  spec: DeliverySpec,
  opts: { allowClose?: boolean; singleTweet?: boolean }
): Promise<void> {
  const allowClose = opts.allowClose !== false;
  const singleTweet = opts.singleTweet === true;

  stripAutoMarker();

  const article = await waitForArticle();
  if (!article) {
    showInPlaceToast(localize('error_reload', 'Reload the page and try again.'));
    return;
  }

  const settings = await loadSettings();
  const isMarkdown = spec.delivery === 'obsidian' || spec.format === 'md';

  // Markdown needs engagement data only if a renderer wants it; the other
  // formats (CSV/JSON/HTML) always get it regardless of the toggles.
  const response = await extract({
    includeMetadata: isMarkdown ? settings.includeMetadata || settings.inlineStats : true,
    singleTweet,
  });
  if (!response.success || !response.data) {
    showInPlaceToast(response.error || localize('error_unexpected', 'An unexpected error occurred.'));
    return;
  }

  await deliverSingleExport(response.data, spec, settings, { allowClose });
}

// Alternate single-export formats (TXT/HTML/JSON/CSV) for the context menu.
// `copy-txt` puts plain text on the clipboard; the rest download a file.
function formatActionParams(raw: unknown): DeliverySpec | null {
  switch (raw) {
    case 'copy-txt': return { delivery: 'copy', format: 'txt' };
    case 'txt': return { delivery: 'download', format: 'txt' };
    case 'html': return { delivery: 'download', format: 'html' };
    case 'json': return { delivery: 'download', format: 'json' };
    case 'csv': return { delivery: 'download', format: 'csv' };
    default: return null;
  }
}

function coerceDelivery(raw: unknown): Delivery {
  return raw === 'copy' ? 'copy' : raw === 'obsidian' ? 'obsidian' : 'download';
}

const autoMatch = window.location.hash.match(AUTO_MARKER_RE);
if (autoMatch) {
  const raw = autoMatch[1];
  const fmt = formatActionParams(raw);
  if (raw === 'pdf') {
    // PDF runs its own pipeline (AST → HTML → html2pdf) without the
    // markdown/postProcess flow that the other actions share.
    stripAutoMarker();
    runPdfExport().then(() => void recordExport()).catch((err) => console.error('XClipper PDF export failed:', err));
  } else if (fmt) {
    const singleTweet = AUTO_SINGLE_MARKER_RE.test(window.location.hash);
    autoExtract(fmt, { singleTweet });
  } else {
    const singleTweet = AUTO_SINGLE_MARKER_RE.test(window.location.hash);
    autoExtract({ delivery: coerceDelivery(raw), format: 'md' }, { singleTweet });
  }
}

// ─── Scroll batch worker (#xclipper=batch) ──────────────────────────
if (isScrollWorkerHash(window.location.hash)) {
  void runScrollWorker();
}

// ─── Full-text window (#xclipper=fulltext) ──────────────────────────
if (/[#&]xclipper=fulltext/.test(window.location.hash)) {
  void runFullTextExtract(/[#&]original=1(?:&|$)/.test(window.location.hash));
}

// ─── In-place triggers (same-tab extraction) ────────────────────────
// Used when the user clicks the inline button or context menu while
// already on the tweet's permalink page — no point opening a new tab.

window.addEventListener('xclipper:autoextract', (e: Event) => {
  const detail = (e as CustomEvent).detail as
    | { action?: string; single?: boolean }
    | undefined;
  autoExtract(
    { delivery: coerceDelivery(detail?.action), format: 'md' },
    {
      allowClose: false,
      singleTweet: detail?.single === true,
    }
  );
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.action === 'XCLIPPER_AUTOEXTRACT') {
    const fmt = formatActionParams(msg.subAction);
    if (msg.subAction === 'pdf') {
      // PDF uses its own AST → HTML → print pipeline, not the markdown flow.
      runPdfExport()
        .then(() => sendResponse({ ok: true }))
        .catch((err: unknown) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
    } else if (fmt) {
      autoExtract(fmt, {
        allowClose: false,
        singleTweet: msg.single === true,
      }).then(() => sendResponse({ ok: true }));
    } else {
      autoExtract(
        { delivery: coerceDelivery(msg.subAction), format: 'md' },
        {
          allowClose: false,
          singleTweet: msg.single === true,
        }
      ).then(() => sendResponse({ ok: true }));
    }
    return true;
  }
  return false;
});

// ─── Popup export handoff (issue #191) ──────────────────────────────
chrome.runtime.onConnect.addListener(createPopupHandoff());
