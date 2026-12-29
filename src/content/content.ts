// Content-script bootstrap for x.com pages (status extraction, readiness probe,
// and automatic single-post triggers). Registered on *://x.com/* so SPA
// navigations from feeds/bookmarks to /status/<id> work without a reload.
// Wires runtime listeners, in-page events, and URL hash markers to focused
// content modules (issue #219).

import type { AutoExtractRequest } from '../types/messages';
import { isStatusUrl } from '../shared/x-routes';
import { createAutoTriggers } from './auto-triggers';
import { runFullTextExtract } from './full-text';
import { runPdfExport } from './pdf-export';
import { createPopupHandoff } from './popup-handoff';
import { probeSingleReadiness } from './readiness';
import { isScrollWorkerHash, runScrollWorker } from './scroll-worker';

export { extract } from './extract';

const autoTriggers = createAutoTriggers();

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

  return false;
});

// ─── Popup Export Handoff (SINGLE_EXPORT_PORT, issue #191) ──────────

chrome.runtime.onConnect.addListener(createPopupHandoff());

// ─── In-page Trigger & URL Marker Dispatch ──────────────────────────

window.addEventListener('xclipper:autoextract', (event) => {
  if (!isStatusUrl(window.location.href)) return;
  autoTriggers.handleEvent(event);
});

if (isStatusUrl(window.location.href)) {
  autoTriggers.runHashTrigger(window.location.hash);
  if (isScrollWorkerHash(window.location.hash)) {
    void runScrollWorker();
  }
  if (/[#&]xclipper=fulltext/.test(window.location.hash)) {
    void runFullTextExtract(/[#&]original=1(?:&|$)/.test(window.location.hash));
  }
}
