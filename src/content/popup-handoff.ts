// Popup export handoff (SINGLE_EXPORT_PORT state machine, issue #191).
//
// While the popup is open, it does the last step itself: a content script
// can't write the clipboard while the popup has the focus. When the popup
// closes before it claims that step, Chrome stops the popup's code, so the
// content script does the step here and shows the result in a toast.

import type {
  DownloadRequest,
  ExtractedContent,
  SingleExportClaimMessage,
  SingleExportDownloadMessage,
  SingleExportDownloadedMessage,
  SingleExportRequest,
  SingleExportResultMessage,
  SingleExportState,
} from '../types/messages';
import { SINGLE_EXPORT_PORT } from '../types/messages';
import { recordExport } from '../shared/review-prompt';
import {
  deliverSingleExport,
  localize,
  sendDownload,
  showInPlaceToast,
} from './delivery';
import { extract } from './extract';

interface PopupExport {
  request: SingleExportRequest;
  // The popup that asked. null when it closed before it claimed the last step.
  owner: chrome.runtime.Port | null;
  data?: ExtractedContent;
  // The popup claimed the export with SINGLE_EXPORT_DOWNLOAD, and the
  // background has not answered yet.
  downloading?: boolean;
}

type PopupPortMessage =
  | SingleExportRequest
  | SingleExportClaimMessage
  | SingleExportDownloadMessage;

export function createPopupHandoff(): (port: chrome.runtime.Port) => void {
  let popupExport: PopupExport | null = null;
  const popupPorts = new Set<chrome.runtime.Port>();

  function endPopupExport(job: PopupExport): void {
    if (popupExport !== job) return;
    popupExport = null;
    const state: SingleExportState = { action: 'SINGLE_EXPORT_STATE', busy: null };
    for (const port of popupPorts) port.postMessage(state);
  }

  async function finishPopupExport(job: PopupExport, data: ExtractedContent): Promise<void> {
    const { target, format, settings } = job.request;
    try {
      await deliverSingleExport(data, { delivery: target, format }, settings, {
        allowClose: false,
        allowZip: true,
      });
    } finally {
      endPopupExport(job);
    }
  }

  async function runPopupExport(port: chrome.runtime.Port, request: SingleExportRequest): Promise<void> {
    // One export at a time: each one can open a helper window. A popup opened
    // again can ask before SINGLE_EXPORT_STATE reached it, so send it again.
    if (popupExport) {
      const state: SingleExportState = { action: 'SINGLE_EXPORT_STATE', busy: popupExport.request.target };
      port.postMessage(state);
      return;
    }
    const job: PopupExport = { request, owner: port };
    popupExport = job;
    const { settings, target, format } = request;
    // Markdown needs engagement data only if a renderer wants it; the other
    // formats (CSV/JSON/HTML) always get it regardless of the toggles.
    const isMarkdown = target === 'obsidian' || format === 'md';
    const response = await extract({
      includeMetadata: isMarkdown ? settings.includeMetadata || settings.inlineStats : true,
    });
    if (job.owner) {
      if (response.success && response.data) job.data = response.data;
      else if (popupExport === job) popupExport = null;
      const msg: SingleExportResultMessage = { action: 'SINGLE_EXPORT_RESULT', response };
      job.owner.postMessage(msg);
      return;
    }
    if (!response.success || !response.data) {
      showInPlaceToast(response.error || localize('error_unexpected', 'An unexpected error occurred.'));
      endPopupExport(job);
      return;
    }
    await finishPopupExport(job, response.data);
  }

  // The popup's own download. The export stays busy until the background
  // answers, so a popup opened again in the meantime sees it.
  async function downloadForPopup(port: chrome.runtime.Port, request: DownloadRequest): Promise<void> {
    const job = popupExport?.owner === port ? popupExport : null;
    if (job) job.downloading = true;
    const error = await sendDownload(request);
    if (job && !job.owner) {
      // The popup closed while the background worked.
      showInPlaceToast(error ?? localize('downloaded', 'Downloaded!'));
      if (!error) void recordExport();
    } else {
      const msg: SingleExportDownloadedMessage = { action: 'SINGLE_EXPORT_DOWNLOADED', error };
      port.postMessage(msg);
    }
    if (job) endPopupExport(job);
  }

  return function handlePopupConnect(port: chrome.runtime.Port): void {
    if (port.name !== SINGLE_EXPORT_PORT) return;
    popupPorts.add(port);
    // A popup opened again during an export must not show its idle state.
    if (popupExport) {
      const state: SingleExportState = { action: 'SINGLE_EXPORT_STATE', busy: popupExport.request.target };
      port.postMessage(state);
    }
    port.onMessage.addListener((msg: PopupPortMessage) => {
      if (msg.action === 'SINGLE_EXPORT') void runPopupExport(port, msg);
      else if (msg.action === 'SINGLE_EXPORT_DOWNLOAD') void downloadForPopup(port, msg.request);
      else if (msg.action === 'SINGLE_EXPORT_CLAIM' && popupExport?.owner === port) popupExport = null;
    });
    port.onDisconnect.addListener(() => {
      popupPorts.delete(port);
      const job = popupExport;
      if (job?.owner !== port) return;
      job.owner = null;
      // Extraction is done but the popup closed before it claimed the last step.
      if (job.data && !job.downloading) void finishPopupExport(job, job.data);
    });
  };
}
