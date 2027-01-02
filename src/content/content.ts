// Content-script bootstrap for x.com pages (status extraction, readiness probe,
// inline actions, timeline harvesting, selection mode, and automatic single-post
// triggers). Registered on *://x.com/* as one bundle so SPA navigations from
// feeds/bookmarks to /status/<id> work without a reload (issues #219, #265).

import type {
  AutoExtractRequest,
  HarvestRequest,
  HarvestResetRequest,
  SelectionRequest,
} from '../types/messages';
import { isStatusUrl } from '../shared/x-routes';
import { createAutoTriggers } from './auto-triggers';
import { runFullTextExtract } from './full-text';
import { initInjector } from './injector';
import { runPdfExport } from './pdf-export';
import { createPopupHandoff } from './popup-handoff';
import { probeSingleReadiness } from './readiness';
import { isScrollWorkerHash, runScrollWorker } from './scroll-worker';

export { extract } from './extract';

const autoTriggers = createAutoTriggers();
const injector = initInjector({
  onAutoExtract: ({ action, single }) => {
    if (!isStatusUrl(window.location.href)) return;
    autoTriggers.triggerInline({ action, single });
  },
});

// ─── Runtime Message Listener ───────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.action === 'SINGLE_READINESS_PROBE') {
    sendResponse(probeSingleReadiness());
    return false;
  }

  if (message.action === 'EXPORT_PDF') {
    runPdfExport().then(
      () => sendResponse({ success: true }),
      (err: unknown) =>
        sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  }

  if (message.action === 'XCLIPPER_AUTOEXTRACT') {
    autoTriggers.handleMessage(message as AutoExtractRequest, sendResponse);
    return true;
  }

  if (
    message.action === 'XCLIPPER_HARVEST' ||
    message.action === 'XCLIPPER_HARVEST_RESET' ||
    message.action === 'XCLIPPER_SELECTION'
  ) {
    injector.handleMessage(
      message as HarvestRequest | HarvestResetRequest | SelectionRequest,
      sendResponse,
    );
    return false;
  }

  return false;
});

// ─── Popup Export Handoff (SINGLE_EXPORT_PORT, issue #191) ──────────

chrome.runtime.onConnect.addListener(createPopupHandoff());

// ─── URL Marker Dispatch ────────────────────────────────────────────

if (isStatusUrl(window.location.href)) {
  autoTriggers.runHashTrigger(window.location.hash);
  if (isScrollWorkerHash(window.location.hash)) {
    void runScrollWorker();
  }
  if (/[#&]xclipper=fulltext/.test(window.location.hash)) {
    void runFullTextExtract(/[#&]original=1(?:&|$)/.test(window.location.hash));
  }
}
