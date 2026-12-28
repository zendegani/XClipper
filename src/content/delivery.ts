// Content-side Single-export Delivery adapter and in-page toast UI.
// Shared by automatic single-post triggers and the closed-popup handoff.

import type {
  DownloadRequest,
  DownloadResponse,
  ExtractedContent,
  ResolveVideoUrlsResponse,
} from '../types/messages';
import type { Settings } from '../shared/settings';
import {
  deliver,
  formatDeliveryFailure,
  shouldRecordDelivery,
  VIDEO_UNRESOLVED_NOTICE,
  type DeliveryHost,
  type DeliverySpec,
} from '../shared/single-export';
import { recordExport } from '../shared/review-prompt';
import { delay } from './dom';

export const localize = (key: string, fallback: string): string =>
  chrome.i18n.getMessage(key) || fallback;

// Clipboard write with a hidden-textarea fallback for when the Clipboard API is
// blocked (e.g. the tab isn't focused).
// Returns whether the text reached the clipboard.
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    return copied;
  }
}

// Returns the error to show, or null when Chrome started the download.
export async function sendDownload(msg: DownloadRequest): Promise<string | null> {
  const response = await new Promise<DownloadResponse | undefined>((resolve) => {
    chrome.runtime.sendMessage(msg, (r?: DownloadResponse) => {
      resolve(chrome.runtime.lastError ? undefined : r);
    });
  });
  if (response?.success) return null;
  return response?.error || chrome.i18n.getMessage('download_failed') || 'Download failed.';
}

function contentDeliveryHost(allowClose: boolean): DeliveryHost {
  return {
    resolveVideoUrls(tweetId) {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage(
          { action: 'RESOLVE_VIDEO_URLS', tweetId },
          (r?: ResolveVideoUrlsResponse) => resolve(chrome.runtime.lastError ? [] : r?.urls ?? [])
        );
      });
    },
    copy: copyText,
    download: sendDownload,
    openObsidian(url) {
      if (allowClose) {
        // New-tab flow: navigate the tab itself so the OS protocol handler
        // picks it up.
        window.location.href = url;
      } else {
        // In-place flow (already on the tweet's permalink): don't navigate the
        // user away from x.com. Pop a throwaway tab whose only job is to hand
        // the URL off to the OS, then show a confirmation toast.
        window.open(url, '_blank', 'noopener');
      }
    },
  };
}

// The last step of a single export: delegate formatting and side effects to
// shared single-export.deliver(), then show a toast and (when opened in a new
// tab) close the tab. In-page flows and a popup export whose popup closed both
// end here. `allowZip` is true only for the closed-popup handoff — in-page
// flows don't offer a Zip control.
export async function deliverSingleExport(
  data: ExtractedContent,
  spec: DeliverySpec,
  settings: Settings,
  opts: { allowClose: boolean; allowZip?: boolean }
): Promise<void> {
  const { allowClose } = opts;
  const deliverySettings = opts.allowZip ? settings : { ...settings, batchZip: false };
  const result = await deliver(data, spec, deliverySettings, contentDeliveryHost(allowClose));

  if (!result.ok) {
    // On failure, keep the tab open so the user can read the error.
    showInPlaceToast(formatDeliveryFailure(result, localize));
    return;
  }

  if (shouldRecordDelivery(result)) {
    void recordExport();
  }

  // In-place runs (inline button / context menu on the current page) get a
  // brief toast since there's no popup UI or new tab to provide feedback.
  // Obsidian gets it in a new tab too: that tab stays open, and the toast is
  // the only sign the note replaced the user's clipboard.
  // A video that stays a link gets a toast in both flows, and the tab stays
  // open so the user can read it.
  if (result.videoUnresolved) {
    showInPlaceToast(localize(...VIDEO_UNRESOLVED_NOTICE));
  } else if (!allowClose || result.delivery === 'obsidian') {
    const key =
      result.delivery === 'copy' ? 'copied'
      : result.delivery === 'obsidian' ? 'obsidian_opened'
      : 'downloaded';
    const fallback =
      result.delivery === 'copy' ? 'Copied!'
      : result.delivery === 'obsidian' ? 'Note copied to clipboard. Opening Obsidian…'
      : 'Downloaded!';
    showInPlaceToast(localize(key, fallback));
  }

  // The Obsidian flow navigates the tab to an `obsidian://` URL, which triggers
  // an OS-level "Open Obsidian.app?" prompt that the user must confirm. Closing
  // the tab here would dismiss that prompt before they can answer it, so the
  // close-after-export toggle is intentionally skipped for this action.
  if (allowClose && settings.closeTabAfterExport && result.delivery !== 'obsidian' && !result.videoUnresolved) {
    await delay(400);
    window.close();
  }
}

export function showInPlaceToast(text: string): void {
  const t = document.createElement('div');
  t.textContent = text;
  t.style.cssText = [
    'position:fixed',
    'top:24px',
    'left:50%',
    'transform:translateX(-50%) translateY(-8px)',
    'background:rgba(15,20,25,0.92)',
    'color:#fff',
    'padding:10px 16px',
    'border-radius:9999px',
    'font:500 14px/1.2 system-ui,-apple-system,Segoe UI,sans-serif',
    'box-shadow:0 4px 16px rgba(0,0,0,0.25)',
    'z-index:2147483647',
    'pointer-events:none',
    'opacity:0',
    'transition:opacity 180ms ease,transform 180ms ease',
  ].join(';');
  document.body.appendChild(t);
  requestAnimationFrame(() => {
    t.style.opacity = '1';
    t.style.transform = 'translateX(-50%) translateY(0)';
  });
  setTimeout(() => {
    t.style.opacity = '0';
    t.style.transform = 'translateX(-50%) translateY(-8px)';
    setTimeout(() => t.remove(), 220);
  }, 2000);
}
