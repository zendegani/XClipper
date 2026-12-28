// Content-script bootstrap for x.com/*/status/* pages.
// Wires runtime listeners, in-page events, and URL hash markers to focused
// content modules (issue #219).

import type { AutoExtractRequest } from '../types/messages';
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

window.addEventListener('xclipper:autoextract', autoTriggers.handleEvent);

autoTriggers.runHashTrigger(window.location.hash);
if (isScrollWorkerHash(window.location.hash)) {
  void runScrollWorker();
}
if (/[#&]xclipper=fulltext/.test(window.location.hash)) {
  void runFullTextExtract(/[#&]original=1(?:&|$)/.test(window.location.hash));
}
