// Automatic single-post triggers: URL hash markers (`#xclipper=`),
// in-page `xclipper:autoextract` CustomEvents from injector.ts, and
// `XCLIPPER_AUTOEXTRACT` runtime messages from the background context menu.
// Unrelated to the Auto Full batch engine (see GLOSSARY.md).

import type { AutoExtractRequest } from '../types/messages';
import { loadSettings } from '../shared/settings';
import type { Delivery, DeliverySpec } from '../shared/single-export';
import { recordExport } from '../shared/review-prompt';
import { deliverSingleExport, localize, showInPlaceToast } from './delivery';
import { extract } from './extract';
import { runPdfExport } from './pdf-export';
import { waitForArticle } from './wait';

// `copy-txt` precedes `copy` in the alternation so the longer token isn't
// captured/stripped as a bare `copy`.
const AUTO_MARKER_TOKENS = 'copy-txt|download|copy|obsidian|pdf|txt|html|json|csv|1';
const AUTO_MARKER_RE = new RegExp(`[#&]xclipper=(${AUTO_MARKER_TOKENS})`);
const AUTO_SINGLE_MARKER_RE = /[#&]xclipper_single=1/;
const AUTO_MARKER_STRIP_RE = new RegExp(`[#&]xclipper(?:_single)?=(?:${AUTO_MARKER_TOKENS})`, 'g');

// Strip the marker from the URL so refreshes don't re-trigger the export.
function stripAutoMarker(): void {
  try {
    const cleanHash = window.location.hash.replace(AUTO_MARKER_STRIP_RE, '').replace(/^#$/, '');
    history.replaceState(null, '', window.location.pathname + window.location.search + (cleanHash || ''));
  } catch {
    // history API may be unavailable in some contexts; ignore
  }
}

function coerceDelivery(raw: unknown): Delivery {
  return raw === 'copy' ? 'copy' : raw === 'obsidian' ? 'obsidian' : 'download';
}

// Map a non-PDF trigger token (`subAction` or `#xclipper=` value) to its
// Delivery + format. `copy-txt` puts plain text on the clipboard; alternate
// formats download a file; everything else uses Markdown.
function parseTriggerSpec(raw: unknown): DeliverySpec {
  switch (raw) {
    case 'copy-txt': return { delivery: 'copy', format: 'txt' };
    case 'txt': return { delivery: 'download', format: 'txt' };
    case 'html': return { delivery: 'download', format: 'html' };
    case 'json': return { delivery: 'download', format: 'json' };
    case 'csv': return { delivery: 'download', format: 'csv' };
    default: return { delivery: coerceDelivery(raw), format: 'md' };
  }
}

export interface AutoTriggers {
  runHashTrigger: (hash: string) => boolean;
  handleEvent: (event: Event) => void;
  handleMessage: (
    msg: AutoExtractRequest,
    sendResponse: (response: { ok: boolean; error?: string }) => void
  ) => void;
}

export function createAutoTriggers(): AutoTriggers {
  let triggerInFlight = false;

  async function runSingleExportTrigger(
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

  async function triggerSingleExport(
    spec: DeliverySpec,
    opts: { allowClose?: boolean; singleTweet?: boolean } = {}
  ): Promise<void> {
    if (triggerInFlight) return;
    triggerInFlight = true;
    try {
      await runSingleExportTrigger(spec, opts);
    } finally {
      triggerInFlight = false;
    }
  }

  function runHashTrigger(hash: string): boolean {
    const autoMatch = hash.match(AUTO_MARKER_RE);
    if (!autoMatch) return false;

    const raw = autoMatch[1];
    if (raw === 'pdf') {
      // PDF runs its own pipeline (AST → HTML → print) without the
      // markdown/postProcess flow that the other actions share.
      stripAutoMarker();
      runPdfExport()
        .then(() => void recordExport())
        .catch((err) => console.error('XClipper PDF export failed:', err));
    } else {
      const singleTweet = AUTO_SINGLE_MARKER_RE.test(hash);
      void triggerSingleExport(parseTriggerSpec(raw), { singleTweet });
    }
    return true;
  }

  // Used when the user clicks the inline button while already on the tweet's
  // permalink page — no point opening a new tab.
  function handleEvent(event: Event): void {
    const detail = (event as CustomEvent).detail as
      | { action?: string; single?: boolean }
      | undefined;
    void triggerSingleExport(
      { delivery: coerceDelivery(detail?.action), format: 'md' },
      {
        allowClose: false,
        singleTweet: detail?.single === true,
      }
    );
  }

  function handleMessage(
    msg: AutoExtractRequest,
    sendResponse: (response: { ok: boolean; error?: string }) => void
  ): void {
    if (msg.subAction === 'pdf') {
      // PDF uses its own AST → HTML → print pipeline, not the markdown flow.
      runPdfExport()
        .then(() => sendResponse({ ok: true }))
        .catch((err: unknown) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
    } else {
      void triggerSingleExport(parseTriggerSpec(msg.subAction), {
        allowClose: false,
        singleTweet: msg.single === true,
      }).then(() => sendResponse({ ok: true }));
    }
  }

  return { runHashTrigger, handleEvent, handleMessage };
}
