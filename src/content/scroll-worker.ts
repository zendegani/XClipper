// Scroll batch worker (#xclipper=batch).
// The unfocused worker tab opened by the background Scroll orchestrator
// (ADR 0002) lands here. Extract the Content AST with the user's saved
// settings and report back — the background owns the queue, the throttle,
// and the batch sink. Errors and interstitials are reported too so the
// orchestrator can pause or skip-and-record instead of waiting for its timeout.

import type { ScrollBatchItemResultMessage } from '../types/messages';
import { loadSettings } from '../shared/settings';
import { detectInterstitial } from './dom';
import { extract } from './extract';
import { waitForArticle } from './wait';

const BATCH_MARKER_RE = /[#&]xclipper=batch/;

export function isScrollWorkerHash(hash: string): boolean {
  return BATCH_MARKER_RE.test(hash);
}

export async function runScrollWorker(opts?: { waitTimeoutMs?: number }): Promise<void> {
  let msg: ScrollBatchItemResultMessage;
  try {
    const tWait0 = performance.now();
    const article = await waitForArticle(opts?.waitTimeoutMs);
    const waitMs = Math.round(performance.now() - tWait0);
    if (!article) {
      const interstitial = detectInterstitial();
      if (interstitial) {
        msg = {
          action: 'SCROLL_BATCH_ITEM_RESULT',
          url: window.location.href,
          success: false,
          interstitial,
        };
        chrome.runtime.sendMessage(msg);
        return;
      }
      throw new Error('Timed out waiting for tweet content');
    }

    const settings = await loadSettings();
    const tEx0 = performance.now();
    const response = await extract({
      includeMetadata: settings.includeMetadata || settings.inlineStats,
      fullText: false,
    });
    const extractMs = Math.round(performance.now() - tEx0);
    if (!response.success || !response.data) {
      throw new Error(response.error || 'Extraction failed');
    }
    msg = {
      action: 'SCROLL_BATCH_ITEM_RESULT',
      url: window.location.href,
      success: true,
      doc: response.data.body,
      timings: { waitMs, extractMs },
    };
  } catch (err) {
    msg = {
      action: 'SCROLL_BATCH_ITEM_RESULT',
      url: window.location.href,
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  // Stop loading below-the-fold recommendations/ads while the orchestrator's
  // throttle runs (ADR 0002 #9). Only safe *after* extraction — stopping
  // earlier can abort the fetches that hydrate the rest of a thread.
  try {
    window.stop();
  } catch {
    // ignore
  }
  chrome.runtime.sendMessage(msg);
}
