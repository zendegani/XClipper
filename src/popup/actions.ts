// The four export flows (Download / Copy / PDF / Add to Obsidian) plus the
// shared extraction call and the status/loading UI they drive. Snapshots the
// current form settings via readSettingsForm(); it does not own any settings state.

import type {
  ExtractResponse,
  DownloadRequest,
  DownloadResponse,
  ExtractedContent,
  ResolveVideoUrlsResponse,
  SingleExportClaimMessage,
  SingleExportDownloadMessage,
  SingleExportDownloadedMessage,
  SingleExportRequest,
  SingleExportResultMessage,
  SingleExportState,
  SingleReadinessInfo,
} from '../types/messages';
import { SINGLE_EXPORT_PORT } from '../types/messages';
import {
  deliver,
  formatDeliveryFailure,
  VIDEO_UNRESOLVED_NOTICE,
  type Delivery,
  type DeliveryHost,
  type DeliveryResult,
} from '../shared/single-export';
import { recordExport } from '../shared/review-prompt';
import { hostMatches } from '../shared/media';
import { isStatusUrl } from '../shared/x-routes';
import type { SettingsForm } from './settings-form';
import { POPUP_EVENTS } from './events';
import type { BatchFormat, Settings } from '../shared/settings';
import type { PopupDom } from './dom';
import { SURFACE_PRIORITY, type SurfaceStack } from './surfaces';

type LoadingTarget = 'download' | 'copy' | 'obsidian' | 'pdf';

const SINGLE_RELOAD_TIMEOUT_MS = 10_000;

const localize = (key: string, fallback: string): string =>
  chrome.i18n.getMessage(key) || fallback;

function localizeWith(key: string, fallback: string, subs: string[]): string {
  const msg = chrome.i18n.getMessage(key, subs);
  if (msg) return msg;
  return subs.reduce((acc, sub, i) => acc.replace(`$${i + 1}`, sub), fallback);
}

function formatReadinessCounts(info: SingleReadinessInfo): string {
  const parts: string[] = [];
  if (
    (info.kind === 'tweet' || info.kind === 'thread') &&
    typeof info.postCount === 'number' &&
    info.postCount > 0
  ) {
    const formattedPosts = info.postCount.toLocaleString();
    parts.push(
      info.postCount === 1
        ? localizeWith('single_count_post', '$1 post', [formattedPosts])
        : localizeWith('single_count_posts', '$1 posts', [formattedPosts])
    );
  }
  if (typeof info.mediaCount === 'number' && info.mediaCount > 0) {
    const formattedMedia = info.mediaCount.toLocaleString();
    parts.push(
      info.mediaCount === 1
        ? localizeWith('single_count_media_one', '$1 media', [formattedMedia])
        : localizeWith('single_count_media', '$1 media', [formattedMedia])
    );
  }
  return parts.join(' · ');
}

// Another export still runs in this tab, and the popup already shows it as
// busy (SINGLE_EXPORT_STATE). Not an error to show.
class ExportBusyError extends Error {}

type SettingsFormActionsDeps = Pick<
  SettingsForm,
  'readSingleFormat' | 'applySingleFormat' | 'persistAll' | 'readSettingsForm'
>;

export function createActions(
  dom: PopupDom,
  settingsForm: SettingsFormActionsDeps,
  surfaces: SurfaceStack,
  signal: AbortSignal
) {
  const {
    doc,
    btnDownload,
    btnCopy,
    btnPdf,
    btnObsidian,
    btnSingleReadinessReload,
    fmtButtons,
    btnFmtTrigger,
    fmtMenu,
    singleReadinessCounts,
    singleReadinessPill,
    singleReadinessStatus,
    singleReadinessSub,
    statusEl,
  } = dom;

  const { readSingleFormat, applySingleFormat, persistAll, readSettingsForm } = settingsForm;

  // Every button the export flows disable while one of them is running.
  // Controls stay visually active/clickable off x.com so clicking surfaces an
  // inline hint instead of greying out the Single export surface.
  const allExportButtons = [btnDownload, btnCopy, btnPdf, btnObsidian, btnFmtTrigger, ...fmtButtons];

  const LOADING_TARGETS: Record<
    LoadingTarget,
    {
      button: HTMLButtonElement;
      idleKey: string;
      idleFallback: string;
      busyKey: string;
      busyFallback: string;
    }
  > = {
    download: {
      button: btnDownload,
      idleKey: 'btn_download',
      idleFallback: 'Download',
      busyKey: 'extracting',
      busyFallback: 'Extracting…',
    },
    copy: {
      button: btnCopy,
      idleKey: 'btn_copy',
      idleFallback: 'Copy',
      busyKey: 'extracting',
      busyFallback: 'Extracting…',
    },
    obsidian: {
      button: btnObsidian,
      idleKey: 'btn_obsidian',
      idleFallback: 'Add to Obsidian',
      busyKey: 'extracting',
      busyFallback: 'Extracting…',
    },
    pdf: {
      button: btnPdf,
      idleKey: 'btn_pdf',
      idleFallback: 'Export PDF',
      busyKey: 'rendering_pdf',
      busyFallback: 'Rendering PDF…',
    },
  };

  let exportLoading = false;
  let resolvingTarget = false;
  let probedTabId: number | undefined;
  let statusHideTimer: ReturnType<typeof setTimeout> | undefined;
  let singleReloading = false;
  let readinessGen = 0;
  let activeReloadCleanup: (() => void) | undefined;

  // The popup's port to the tab's content script (issue #191). Chrome closes it
  // when the popup closes. Then the content script does the last step of an
  // export that the popup did not claim. null when the tab has no content script.
  let tabPort: chrome.runtime.Port | null = null;
  let tabPortReady: Promise<void> = Promise.resolve();
  let onExtractResult: ((response: ExtractResponse | 'busy' | undefined) => void) | null = null;
  let onDownloadResult: ((error: string | null) => void) | null = null;

  signal.addEventListener(
    'abort',
    () => {
      if (statusHideTimer !== undefined) {
        clearTimeout(statusHideTimer);
        statusHideTimer = undefined;
      }
      activeReloadCleanup?.();
      activeReloadCleanup = undefined;
      const port = tabPort;
      tabPort = null;
      onExtractResult = null;
      onDownloadResult = null;
      port?.disconnect?.();
    },
    { once: true }
  );

  function closeFormatMenu(restoreFocus: boolean): void {
    if (!fmtMenu || fmtMenu.classList.contains('hidden')) return;
    fmtMenu.classList.add('hidden');
    btnFmtTrigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !btnFmtTrigger?.disabled) btnFmtTrigger?.focus();
  }

  function clearStatus(): void {
    if (statusHideTimer !== undefined) {
      clearTimeout(statusHideTimer);
      statusHideTimer = undefined;
    }
    statusEl.className = 'status hidden';
  }

  function showStatus(message: string, type: 'success' | 'error' | 'info'): void {
    if (signal.aborted) return;
    if (statusHideTimer !== undefined) {
      clearTimeout(statusHideTimer);
      statusHideTimer = undefined;
    }
    statusEl.textContent = message;
    statusEl.className = `status ${type}`;

    // Auto-hide success messages after 3 seconds
    if (type === 'success') {
      statusHideTimer = setTimeout(() => {
        statusHideTimer = undefined;
        if (!signal.aborted) statusEl.className = 'status hidden';
      }, 3000);
    }
  }

  function setLoading(loading: boolean, target?: LoadingTarget): void {
    exportLoading = loading;
    for (const btn of allExportButtons) btn.disabled = loading;
    if (loading) closeFormatMenu(false);

    for (const [key, cfg] of Object.entries(LOADING_TARGETS) as [
      LoadingTarget,
      (typeof LOADING_TARGETS)[LoadingTarget],
    ][]) {
      const active = loading && (!target || target === key);
      if (loading && target && target !== key) continue;
      cfg.button.classList.toggle('loading', active);
      if (active) cfg.button.setAttribute('aria-busy', 'true');
      else cfg.button.removeAttribute('aria-busy');
      const label = cfg.button.querySelector('.btn-label');
      if (label) {
        label.textContent = active
          ? chrome.i18n.getMessage(cfg.busyKey) || cfg.busyFallback
          : chrome.i18n.getMessage(cfg.idleKey) || cfg.idleFallback;
      }
    }
  }

  async function connectToTab(): Promise<void> {
    if (signal.aborted) return;
    let tab: chrome.tabs.Tab | undefined;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch {
      return;
    }
    if (signal.aborted) return;
    // Not only on /status/ pages: the user can move to another x.com page while
    // an export runs, and the content script stays in that tab.
    if (!tab?.id || !hostMatches(tab.url || '', 'x.com', 'www.x.com')) return;

    let port: chrome.runtime.Port;
    try {
      port = chrome.tabs.connect(tab.id, { name: SINGLE_EXPORT_PORT });
    } catch {
      tabPort = null;
      return;
    }
    port.onMessage.addListener(
      (msg: SingleExportResultMessage | SingleExportDownloadedMessage | SingleExportState) => {
        if (signal.aborted) return;
        if (msg.action === 'SINGLE_EXPORT_RESULT') {
          onExtractResult?.(msg.response);
          onExtractResult = null;
        } else if (msg.action === 'SINGLE_EXPORT_DOWNLOADED') {
          onDownloadResult?.(msg.error);
          onDownloadResult = null;
        } else if (msg.busy) {
          // An export from a closed popup still runs in this tab. A click that
          // came before this message gets no export of its own.
          onExtractResult?.('busy');
          onExtractResult = null;
          setLoading(false);
          setLoading(true, msg.busy);
        } else {
          setLoading(false);
        }
      }
    );
    port.onDisconnect.addListener(() => {
      // No content script answers, for example an old one after an extension
      // reload. Reading lastError stops Chrome from logging it.
      void chrome.runtime.lastError;
      if (signal.aborted) return;
      tabPort = null;
      onExtractResult?.(undefined);
      onExtractResult = null;
      onDownloadResult?.(chrome.i18n.getMessage('download_failed') || 'Download failed.');
      onDownloadResult = null;
    });
    tabPort = port;
  }

  // Tell the content script that the popup does the last step now, so the
  // content script does not do it too when the popup closes. Send it after
  // every slow step and immediately before the clipboard write.
  function claimExport(): void {
    const msg: SingleExportClaimMessage = { action: 'SINGLE_EXPORT_CLAIM' };
    tabPort?.postMessage(msg);
  }

  // Download through the content script, which also claims the export. The
  // background can take long to answer (zip mode fetches the media first), and
  // if the popup closes before then, the content script shows the answer in a
  // toast. Resolves to the error to show, or null when the download started.
  async function downloadThroughTab(request: DownloadRequest): Promise<string | null> {
    const port = tabPort;
    if (!port) {
      const response: DownloadResponse | undefined = await chrome.runtime.sendMessage(request);
      return response?.success
        ? null
        : response?.error || chrome.i18n.getMessage('download_failed') || 'Download failed.';
    }
    return new Promise((resolve) => {
      onDownloadResult = resolve;
      const msg: SingleExportDownloadMessage = { action: 'SINGLE_EXPORT_DOWNLOAD', request };
      port.postMessage(msg);
    });
  }

  function renderSingleReadiness(info: SingleReadinessInfo): void {
    if (info.ready && (statusEl.classList.contains('info') || statusEl.classList.contains('error'))) {
      clearStatus();
    }

    singleReadinessPill?.classList.toggle('is-idle', !info.ready && !info.needsReload);
    singleReadinessPill?.classList.toggle('is-warn', !info.ready && Boolean(info.needsReload));

    if (singleReadinessStatus) {
      if (info.ready) {
        if (info.kind === 'thread') {
          singleReadinessStatus.textContent = localize('single_status_thread_ready', 'Thread ready');
        } else if (info.kind === 'article') {
          singleReadinessStatus.textContent = localize(
            'single_status_article_ready',
            'Article ready'
          );
        } else {
          singleReadinessStatus.textContent = localize('single_status_post_ready', 'Post ready');
        }
      } else if (info.needsReload) {
        singleReadinessStatus.textContent = localize('single_status_reload', 'Reload needed');
      } else {
        singleReadinessStatus.textContent = localize(
          'single_status_waiting',
          'Waiting for X post'
        );
      }
    }

    if (singleReadinessCounts) {
      const countsText = info.ready ? formatReadinessCounts(info) : '';
      singleReadinessCounts.textContent = countsText;
      singleReadinessCounts.classList.toggle('hidden', countsText.length === 0);
    }

    if (singleReadinessSub) {
      if (info.ready) {
        const subText =
          info.handle && info.summary
            ? `${info.handle} — ${info.summary}`
            : info.handle || info.summary || localize('single_ready_sub_fallback', 'Ready to clip.');
        singleReadinessSub.textContent = subText;
        singleReadinessSub.title = subText;
        singleReadinessSub.classList.remove('is-muted');
      } else if (info.needsReload) {
        singleReadinessSub.textContent = localize(
          'single_reload_sub',
          'Reload this post so XClipper can read it.'
        );
        singleReadinessSub.removeAttribute('title');
        singleReadinessSub.classList.add('is-muted');
      } else {
        singleReadinessSub.textContent = localize(
          'single_waiting_sub',
          'Open a post, thread, or article on x.com to clip.'
        );
        singleReadinessSub.removeAttribute('title');
        singleReadinessSub.classList.add('is-muted');
      }
    }

    if (btnSingleReadinessReload) {
      btnSingleReadinessReload.classList.toggle('hidden', !info.needsReload);
      btnSingleReadinessReload.disabled = false;
      btnSingleReadinessReload.textContent = localize('single_reload_post', 'Reload post');
    }
  }

  async function querySingleReadiness(tabId: number): Promise<SingleReadinessInfo> {
    try {
      const resp = (await chrome.tabs.sendMessage(tabId, {
        action: 'SINGLE_READINESS_PROBE',
      })) as SingleReadinessInfo | undefined;
      if (resp && typeof resp.ready === 'boolean') return resp;
      return { ready: false, needsReload: true };
    } catch {
      return { ready: false, needsReload: true };
    }
  }

  async function reloadSingleStatusTab(): Promise<void> {
    if (singleReloading || signal.aborted) return;
    singleReloading = true;

    let tab: chrome.tabs.Tab | undefined;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch {
      singleReloading = false;
      if (!signal.aborted) window.dispatchEvent(new Event(POPUP_EVENTS.singleReloadDone));
      return;
    }
    if (signal.aborted) {
      singleReloading = false;
      return;
    }

    const targetId = tab?.id ?? probedTabId;
    if (targetId === undefined || (tab?.url && !isStatusUrl(tab.url))) {
      singleReloading = false;
      window.dispatchEvent(new Event(POPUP_EVENTS.singleReloadDone));
      return;
    }

    const finishReload = async (): Promise<void> => {
      try {
        if (signal.aborted) return;
        tabPortReady = connectToTab();
        await tabPortReady;
        if (signal.aborted) return;
        await probeAndRenderSingleReadiness();
      } finally {
        singleReloading = false;
        if (!signal.aborted) window.dispatchEvent(new Event(POPUP_EVENTS.singleReloadDone));
      }
    };

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanupReload = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      chrome.tabs.onUpdated?.removeListener?.(onUpdated);
      if (activeReloadCleanup === cleanupReload) activeReloadCleanup = undefined;
    };
    const onUpdated = (tabId: number, changeInfo: { status?: string }): void => {
      if (signal.aborted || tabId !== targetId || changeInfo.status !== 'complete' || settled) {
        return;
      }
      settled = true;
      cleanupReload();
      void finishReload();
    };

    if (chrome.tabs.onUpdated?.addListener) {
      chrome.tabs.onUpdated.addListener(onUpdated);
      activeReloadCleanup = cleanupReload;
      timer = setTimeout(() => {
        if (settled || signal.aborted) return;
        settled = true;
        cleanupReload();
        void finishReload();
      }, SINGLE_RELOAD_TIMEOUT_MS);
    }

    try {
      await chrome.tabs.reload(targetId);
      if (!chrome.tabs.onUpdated?.addListener) {
        await finishReload();
      }
    } catch {
      if (!settled) {
        settled = true;
        cleanupReload();
        await finishReload();
      }
    }
  }

  async function probeAndRenderSingleReadiness(): Promise<void> {
    if (signal.aborted) return;
    const gen = ++readinessGen;
    let tab: chrome.tabs.Tab | undefined;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch {
      return;
    }
    if (signal.aborted || gen !== readinessGen) return;
    probedTabId = tab?.id;
    if (!tab?.id || !isStatusUrl(tab.url)) {
      renderSingleReadiness({ ready: false });
      return;
    }
    const info = await querySingleReadiness(tab.id);
    if (signal.aborted || gen !== readinessGen) return;
    renderSingleReadiness(info);
  }

  async function refreshSingleReadiness(): Promise<void> {
    if (singleReloading || signal.aborted) return;
    await probeAndRenderSingleReadiness();
  }

  // Confirm the active tab is a clippable x.com status page and transition into
  // loading state. Off x.com or on non-status pages, surfaces an inline info
  // hint in #status and returns null without messaging the tab.
  async function beginSingleExport(target: LoadingTarget): Promise<number | null> {
    if (exportLoading || resolvingTarget || signal.aborted) return null;
    closeFormatMenu(false);
    resolvingTarget = true;
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (signal.aborted) return null;

      if (!tab?.id) {
        showStatus(
          localize('error_no_tab', 'Couldn’t access the current tab. Try reopening the popup.'),
          'error'
        );
        return null;
      }

      const url = tab.url || '';
      if (!hostMatches(url, 'x.com', 'www.x.com')) {
        showStatus(localize('footer_hint', 'Open a post or article on x.com first.'), 'info');
        return null;
      }

      if (!isStatusUrl(url)) {
        showStatus(
          localize(
            'error_specific_page',
            'Open a specific post or article page (URL with /status/).'
          ),
          'info'
        );
        return null;
      }

      setLoading(true, target);
      clearStatus();
      return tab.id;
    } finally {
      resolvingTarget = false;
    }
  }

  // Ask the active tab's content script for the extracted post. Caller must have
  // entered loading state on a verified x.com status tab via beginSingleExport().
  async function extractContent(
    delivery: Delivery,
    format: BatchFormat,
    settings: Settings
  ): Promise<ExtractedContent> {
    await tabPortReady;
    if (!tabPort) {
      // Reconnect lazily if the tab was reloaded while the popup stayed open.
      tabPortReady = connectToTab();
      await tabPortReady;
    }
    const port = tabPort;
    const response = port
      ? await new Promise<ExtractResponse | 'busy' | undefined>((resolve) => {
          onExtractResult = resolve;
          const request: SingleExportRequest = {
            action: 'SINGLE_EXPORT',
            target: delivery,
            format,
            settings,
          };
          port.postMessage(request);
        })
      : undefined;

    // After an extension reload the content script already in the tab is
    // orphaned and can't answer, so the port closes without a result. Surface
    // the "reload the page" hint.
    if (response === 'busy') throw new ExportBusyError();
    if (!response) {
      throw new Error(chrome.i18n.getMessage('error_reload') || 'Reload the page and try again.');
    }
    if (!response.success || !response.data) {
      throw new Error(
        response.error ||
          chrome.i18n.getMessage('error_failed') ||
          'Couldn’t read this post. Reload the page and try again.'
      );
    }

    return response.data;
  }

  const popupDeliveryHost: DeliveryHost = {
    async resolveVideoUrls(tweetId) {
      const response: ResolveVideoUrlsResponse | undefined = await chrome.runtime.sendMessage({
        action: 'RESOLVE_VIDEO_URLS',
        tweetId,
      });
      return response?.urls ?? [];
    },
    async copy(text) {
      // Claim immediately before writing to the clipboard while the popup still
      // has focus (#191), so the content script won't repeat the step on close.
      claimExport();
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
    download: downloadThroughTab,
    openObsidian(url) {
      // Navigate the popup itself to the obsidian:// URL. The OS handler picks
      // it up; the popup closes either way, so we don't leave a blank tab.
      window.location.href = url;
    },
  };

  function showDeliveryStatus(result: DeliveryResult): void {
    if (!result.ok) {
      showStatus(formatDeliveryFailure(result, localize), 'error');
      return;
    }

    if (result.videoUnresolved) {
      showStatus(localize(...VIDEO_UNRESOLVED_NOTICE), 'info');
      return;
    }

    if (result.delivery === 'obsidian') {
      showStatus(
        `✓ ${localize('obsidian_opened', 'Note copied to clipboard. Opening Obsidian…')}`,
        'success'
      );
      return;
    }

    if (result.format === 'md') {
      const labels: Record<ExtractedContent['type'], [string, string]> =
        result.delivery === 'copy'
          ? {
              article: ['article_copied', 'Article copied!'],
              thread: ['thread_copied', 'Thread copied!'],
              tweet: ['tweet_copied', 'Tweet copied!'],
            }
          : {
              article: ['article_downloaded', 'Article downloaded!'],
              thread: ['thread_downloaded', 'Thread downloaded!'],
              tweet: ['tweet_downloaded', 'Tweet downloaded!'],
            };
      const [key, fallback] =
        labels[result.type] ??
        (result.delivery === 'copy' ? ['copied', 'Copied!'] : ['downloaded', 'Downloaded!']);
      showStatus(`✓ ${localize(key, fallback)}`, 'success');
      return;
    }

    const key = result.delivery === 'copy' ? 'copied' : 'downloaded';
    const fallback = result.delivery === 'copy' ? 'Copied!' : 'Downloaded!';
    showStatus(`✓ .${result.ext} ${localize(key, fallback)}`, 'success');
  }

  async function runSingleExport(delivery: Delivery, format: BatchFormat): Promise<void> {
    try {
      const tabId = await beginSingleExport(delivery);
      if (tabId === null || signal.aborted) return;

      const settings = readSettingsForm();
      const data = await extractContent(delivery, format, settings);
      if (signal.aborted) return;
      const result = await deliver(data, { delivery, format }, settings, popupDeliveryHost);
      if (signal.aborted) return;
      showDeliveryStatus(result);
      if (result.ok) {
        void recordExport();
      }
      setLoading(false);
    } catch (err) {
      if (!signal.aborted) handleExtractionError(err);
    }
  }

  function handleExtractionError(err: unknown): void {
    if (err instanceof ExportBusyError) return;
    // The popup shows the error, so the content script must not try the export
    // again when the popup closes.
    claimExport();
    const message =
      err instanceof Error
        ? err.message
        : chrome.i18n.getMessage('error_unexpected') ||
          'Something went wrong. Reload the page and try again.';

    if (message.includes('Receiving end does not exist')) {
      showStatus(
        chrome.i18n.getMessage('error_reload') || 'Reload the page and try again.',
        'error'
      );
    } else {
      showStatus(message, 'error');
    }
    setLoading(false);
  }

  // Wires the four export buttons. Call once on popup mount.
  function init(): void {
    tabPortReady = connectToTab();
    void refreshSingleReadiness();

    btnSingleReadinessReload?.addEventListener(
      'click',
      () => {
        if (probedTabId === undefined) return;
        btnSingleReadinessReload.disabled = true;
        btnSingleReadinessReload.textContent = localize('batch_step_reloading', 'Reloading…');
        void reloadSingleStatusTab();
      },
      { signal }
    );

    window.addEventListener(
      POPUP_EVENTS.singleReloadRequest,
      (e) => {
        e.preventDefault();
        void reloadSingleStatusTab();
      },
      { signal }
    );

    // ─── Download / Copy: dispatch on the selected format ───
    btnDownload.addEventListener(
      'click',
      () => {
        void runSingleExport('download', readSingleFormat());
      },
      { signal }
    );
    btnCopy.addEventListener(
      'click',
      () => {
        void runSingleExport('copy', readSingleFormat());
      },
      { signal }
    );

    // ─── Format selector: upward popover, arrow keys, outside click, Tab ───
    surfaces.register({
      scope: 'single',
      priority: SURFACE_PRIORITY.singleFormatMenu,
      isOpen: () => Boolean(fmtMenu && !fmtMenu.classList.contains('hidden')),
      dismiss: closeFormatMenu,
    });
    btnFmtTrigger?.addEventListener(
      'click',
      () => {
        if (!fmtMenu || btnFmtTrigger.disabled) return;
        if (!fmtMenu.classList.contains('hidden')) {
          closeFormatMenu(false);
          return;
        }
        fmtMenu.classList.remove('hidden');
        btnFmtTrigger.setAttribute('aria-expanded', 'true');
        const selected =
          fmtButtons.find((b) => b.getAttribute('aria-checked') === 'true') ?? fmtButtons[0];
        selected?.focus();
      },
      { signal }
    );
    for (const btn of fmtButtons) {
      btn.addEventListener(
        'click',
        () => {
          applySingleFormat(btn.dataset.format as BatchFormat);
          persistAll();
          closeFormatMenu(true);
        },
        { signal }
      );
    }
    fmtMenu.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Home') {
          e.preventDefault();
          fmtButtons[0]?.focus();
          return;
        }
        if (e.key === 'End') {
          e.preventDefault();
          fmtButtons[fmtButtons.length - 1]?.focus();
          return;
        }
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const i = fmtButtons.indexOf(doc.activeElement as HTMLButtonElement);
        const nextIndex =
          i === -1
            ? step > 0
              ? 0
              : fmtButtons.length - 1
            : (i + step + fmtButtons.length) % fmtButtons.length;
        fmtButtons[nextIndex]?.focus();
      },
      { signal }
    );
    fmtMenu.addEventListener(
      'focusout',
      (e) => {
        if (fmtMenu.classList.contains('hidden')) return;
        const nextFocus = (e as FocusEvent).relatedTarget as Node | null;
        if (nextFocus && (fmtMenu.contains(nextFocus) || btnFmtTrigger?.contains(nextFocus))) return;
        closeFormatMenu(false);
      },
      { signal }
    );
    doc.addEventListener(
      'pointerdown',
      (e) => {
        if (!fmtMenu || fmtMenu.classList.contains('hidden')) return;
        const target = e.target as Node | null;
        if (target && (fmtMenu.contains(target) || btnFmtTrigger?.contains(target))) return;
        closeFormatMenu(false);
      },
      { signal }
    );

    // ─── PDF Export Flow ───
    btnPdf.addEventListener(
      'click',
      async () => {
        try {
          const tabId = await beginSingleExport('pdf');
          if (tabId === null || signal.aborted) return;

          chrome.tabs.sendMessage(tabId, { action: 'EXPORT_PDF' }, (resp) => {
            if (signal.aborted) return;
            if (chrome.runtime.lastError) {
              const msg = chrome.runtime.lastError.message || '';
              // Same friendly hint as the markdown flow: content script isn't on
              // this page (non-/status/ URL or just-reloaded extension).
              if (msg.includes('Receiving end does not exist')) {
                showStatus(
                  chrome.i18n.getMessage('error_reload') || 'Reload the page and try again.',
                  'error'
                );
              } else {
                showStatus(
                  msg || chrome.i18n.getMessage('pdf_failed') || 'PDF export failed.',
                  'error'
                );
              }
            } else if (!resp?.success) {
              showStatus(
                resp?.error || chrome.i18n.getMessage('pdf_failed') || 'PDF export failed.',
                'error'
              );
            } else {
              showStatus(
                `✓ ${chrome.i18n.getMessage('pdf_downloaded') || 'Print preview opened — save as PDF.'}`,
                'success'
              );
            }
            setLoading(false);
          });
        } catch (err) {
          if (!signal.aborted) handleExtractionError(err);
        }
      },
      { signal }
    );

    // ─── Add to Obsidian Flow ───
    btnObsidian.addEventListener(
      'click',
      () => {
        void runSingleExport('obsidian', 'md');
      },
      { signal }
    );
  }

  return {
    init,
    refreshSingleReadiness,
  };
}

export type PopupActions = ReturnType<typeof createActions>;
