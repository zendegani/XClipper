// Root-mounted content-script lifecycle for x.com pages (status extraction,
// readiness probe, inline actions, timeline harvesting, selection mode, popup
// export handoff, and automatic single-post triggers). Mirrors src/popup/mount.ts
// so dispose() cleanly removes runtime listeners and tears down the injector.

import type { AutoExtractRequest } from '../types/messages';
import { isBatchMarkerHash, isStatusUrl, parseFullTextHash } from '../shared/x-routes';
import { createAutoTriggers } from './auto-triggers';
import { runFullTextExtract } from './full-text';
import { initInjector } from './injector';
import { runPdfExport } from './pdf-export';
import { createPopupHandoff } from './popup-handoff';
import { probeSingleReadiness } from './readiness';
import { runScrollWorker } from './scroll-worker';

export interface MountedContent {
  dispose: () => void;
}

export function mountContent(): MountedContent {
  let disposed = false;

  const autoTriggers = createAutoTriggers();
  const injector = initInjector({
    onAutoExtract: (req) => {
      if (disposed || !isStatusUrl(window.location.href)) return;
      autoTriggers.triggerInline(req);
    },
  });

  // ─── Runtime Message Listener ───────────────────────────────────────

  const onMessage = (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ): boolean => {
    if (disposed || !message || typeof message !== 'object') return false;
    const msg = message as Record<string, unknown>;

    if (msg.action === 'SINGLE_READINESS_PROBE') {
      sendResponse(probeSingleReadiness());
      return false;
    }

    if (msg.action === 'EXPORT_PDF') {
      runPdfExport().then(
        () => sendResponse({ success: true }),
        (err: unknown) =>
          sendResponse({
            success: false,
            error: err instanceof Error ? err.message : String(err),
          })
      );
      return true;
    }

    if (msg.action === 'XCLIPPER_AUTOEXTRACT') {
      autoTriggers.handleMessage(msg as unknown as AutoExtractRequest, sendResponse);
      return true;
    }

    // Routes XCLIPPER_HARVEST, XCLIPPER_HARVEST_RESET, and XCLIPPER_SELECTION synchronously.
    injector.handleMessage(msg, sendResponse);
    return false;
  };

  chrome.runtime.onMessage.addListener(onMessage);

  // ─── Popup Export Handoff (SINGLE_EXPORT_PORT, issue #191) ──────────

  const handlePopupConnect = createPopupHandoff();
  const onConnect = (port: chrome.runtime.Port): void => {
    if (disposed) return;
    handlePopupConnect(port);
  };
  chrome.runtime.onConnect.addListener(onConnect);

  // ─── URL Marker Dispatch ────────────────────────────────────────────

  if (isStatusUrl(window.location.href)) {
    autoTriggers.runHashTrigger(window.location.hash);
    if (isBatchMarkerHash(window.location.hash)) {
      void runScrollWorker();
    }
    const fullText = parseFullTextHash(window.location.hash);
    if (fullText) {
      void runFullTextExtract(fullText.original);
    }
  }

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      try {
        chrome.runtime?.onMessage?.removeListener?.(onMessage);
        chrome.runtime?.onConnect?.removeListener?.(onConnect);
      } catch {
        /* extension context gone */
      }
      injector.dispose();
    },
  };
}
