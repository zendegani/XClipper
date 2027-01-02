// Background worker bootstrap and route assembly. Importing this module has
// no side effects; background.ts calls initBackground() once at startup.

import type {
  AutoExtractRequest,
  ContextUrlRequest,
  PdfPrintRequest,
  PdfPrintResponse,
  ResolveVideoUrlsRequest,
  ResolveVideoUrlsResponse,
} from '../types/messages';
import { SETTINGS_KEY } from '../shared/settings';
import { PRINT_STORAGE_PREFIX } from '../shared/storage-keys';
import {
  appendAutoTriggerMarker,
  normalizeStatusUrl,
  type AutoExtractAction,
} from '../shared/x-routes';
import { handleDownloadMd } from './downloads';
import { graphqlBatchRoutes, initGraphqlBatch } from './graphql-batch';
import { receiveFullText, resolveFullText } from './resolve-full-text';
import { resolveVideoUrls } from './resolve-video';
import { listen, type Routes } from './router';
import { initScrollBatch, scrollBatchRoutes } from './scroll-batch';

// ─── Context menu: Save / Copy tweet as Markdown ────────────────────

const MENU_PARENT = 'xclipper-root';
const MENU_SAVE = 'xclipper-save';
const MENU_COPY = 'xclipper-copy';
const MENU_COPY_SINGLE = 'xclipper-copy-single';
const MENU_OBSIDIAN = 'xclipper-obsidian';
const MENU_PDF = 'xclipper-pdf';
const MENU_COPY_TXT = 'xclipper-copy-txt';
const MENU_TXT = 'xclipper-txt';
const MENU_HTML = 'xclipper-html';
const MENU_JSON = 'xclipper-json';
const MENU_CSV = 'xclipper-csv';
const MENU_SEP1 = 'xclipper-sep1';
const MENU_SEP2 = 'xclipper-sep2';

// Last known tweet URL under the user's cursor, set by the injector content
// script on `contextmenu`. Used when info.linkUrl is missing (right-click on
// tweet body or media instead of the timestamp link).
let lastContextUrl: string | null = null;

// The page-context copy of each item carries this suffix on its id.
const MENU_PAGE_SUFFIX = '-page';

function addMenuTree(
  suffix: string,
  scope: Pick<chrome.contextMenus.CreateProperties, 'contexts' | 'targetUrlPatterns'>
): void {
  const documentUrlPatterns = ['*://x.com/*'];
  // Explicit parent suppresses Chrome's auto-group label (which would use
  // the full extension name).
  chrome.contextMenus.create({ ...scope, documentUrlPatterns, id: MENU_PARENT + suffix, title: 'XClipper' });
  // Every child shares the parent's context + URL scoping; only id/title (and
  // separators) vary, so build them through small helpers.
  const common = { ...scope, documentUrlPatterns, parentId: MENU_PARENT + suffix };
  const item = (id: string, msgKey: string, fallback: string): void => {
    chrome.contextMenus.create({ ...common, id: id + suffix, title: chrome.i18n.getMessage(msgKey) || fallback });
  };
  const sep = (id: string): void => {
    chrome.contextMenus.create({ ...common, id: id + suffix, type: 'separator' });
  };

  item(MENU_PDF, 'ctx_export_pdf', 'Export tweet as PDF');
  item(MENU_OBSIDIAN, 'ctx_obsidian_tweet', 'Add tweet to Obsidian');
  sep(MENU_SEP1);
  item(MENU_COPY, 'ctx_copy_tweet', 'Copy tweet as Markdown');
  item(MENU_SAVE, 'ctx_save_tweet', 'Download tweet as Markdown');
  item(MENU_COPY_SINGLE, 'ctx_copy_just_this_tweet', 'Copy just this tweet (no thread)');
  sep(MENU_SEP2);
  item(MENU_COPY_TXT, 'ctx_copy_txt', 'Copy tweet as TXT');
  item(MENU_TXT, 'ctx_download_txt', 'Download tweet as TXT');
  item(MENU_HTML, 'ctx_download_html', 'Download tweet as HTML');
  item(MENU_JSON, 'ctx_download_json', 'Download tweet as JSON');
  item(MENU_CSV, 'ctx_download_csv', 'Download tweet as CSV');
}

export function registerContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    // The same menu twice: once for status links, once for the page. Firefox
    // checks targetUrlPatterns on every click and hides the item when nothing
    // under the cursor is a link, so one link+page item never showed on tweet
    // text there. Chrome checks the pattern only on links and never matches
    // `link` and `page` on the same click, so it still shows one menu.
    addMenuTree('', { contexts: ['link'], targetUrlPatterns: ['*://x.com/*/status/*'] });
    addMenuTree(MENU_PAGE_SUFFIX, { contexts: ['page'] });
  });
}

function menuItemAction(
  menuItemId: unknown
): { action: AutoExtractAction; single: boolean } | null {
  if (menuItemId === MENU_SAVE) return { action: 'download', single: false };
  if (menuItemId === MENU_COPY) return { action: 'copy', single: false };
  if (menuItemId === MENU_COPY_SINGLE) return { action: 'copy', single: true };
  if (menuItemId === MENU_OBSIDIAN) return { action: 'obsidian', single: false };
  if (menuItemId === MENU_PDF) return { action: 'pdf', single: false };
  if (menuItemId === MENU_COPY_TXT) return { action: 'copy-txt', single: false };
  if (menuItemId === MENU_TXT) return { action: 'txt', single: false };
  if (menuItemId === MENU_HTML) return { action: 'html', single: false };
  if (menuItemId === MENU_JSON) return { action: 'json', single: false };
  if (menuItemId === MENU_CSV) return { action: 'csv', single: false };
  return null;
}

export function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab
): void {
  const id = String(info.menuItemId);
  const picked = menuItemAction(id.endsWith(MENU_PAGE_SUFFIX) ? id.slice(0, -MENU_PAGE_SUFFIX.length) : id);
  if (!picked) return;
  const { action, single } = picked;

  // Prefer an explicit link the user right-clicked on, then the URL the
  // injector reported for the tweet under the cursor, then the page URL.
  // Normalize each candidate to /status/<id> — the link may be a sub-path
  // like /history or /photo/1 which would otherwise break extraction.
  const target =
    (info.linkUrl && normalizeStatusUrl(info.linkUrl)) ||
    (lastContextUrl && normalizeStatusUrl(lastContextUrl)) ||
    (info.pageUrl && normalizeStatusUrl(info.pageUrl)) ||
    '';
  if (!target) return;

  const pageNormalized = info.pageUrl ? normalizeStatusUrl(info.pageUrl) : null;

  // If the target tweet IS the current page, extract in place. Right-clicking
  // a reply's timestamp on a permalink page still opens a new tab because the
  // link URL points to a different status id than the page URL.
  if (pageNormalized && pageNormalized === target && tab?.id !== undefined) {
    const autoExtract: AutoExtractRequest = {
      action: 'XCLIPPER_AUTOEXTRACT',
      subAction: action,
      single,
    };
    chrome.tabs.sendMessage(tab.id, autoExtract);
    return;
  }

  chrome.tabs.create({ url: appendAutoTriggerMarker(target, action, single) });
}

function rememberContextUrl(msg: ContextUrlRequest): void {
  lastContextUrl = typeof msg.url === 'string' ? msg.url : null;
}

// ─── One-time legacy settings migration ─────────────────────────────
//
// Project renamed tweet2md → XClipper in v2.0.0. Existing users have
// preferences stored under the old `tweet2md_settings` key. Copy into the
// new `xclipper_settings` key. Runs at SW startup (not just onInstalled) so
// we win the race against any popup/content script that might create an empty
// xclipper_settings before the install event fires. The guard makes it
// idempotent — once xclipper_settings exists, subsequent runs skip.

export function migrateTweet2mdSettings(): void {
  chrome.storage.local.get(['tweet2md_settings', SETTINGS_KEY], (result) => {
    if (!result[SETTINGS_KEY] && result.tweet2md_settings) {
      chrome.storage.local.set({ [SETTINGS_KEY]: result.tweet2md_settings });
    }
  });
}

// ─── PDF via Chrome's print engine ─────────────────────────────────
//
// Content sends PDF_PRINT_REQUEST { html, filenameBase }. We stash the HTML
// in chrome.storage.session keyed by a uuid, then open a tab pointing at
// print.html?key=<uuid>. The print page picks the payload up, hydrates the
// DOM, calls window.print(), and self-closes on afterprint. The user picks
// "Save as PDF" in the print dialog — Chrome's native print engine
// produces selectable text, clickable links, real Unicode, and proper
// pagination for free. See ADR 0001 → "Renderer decisions".

const bgLog = (...args: unknown[]): void => console.log('[xclipper bg]', ...args);

export async function printPdf(message: PdfPrintRequest): Promise<PdfPrintResponse> {
  bgLog('PDF_PRINT_REQUEST received, html length =', message.html.length);
  try {
    // crypto.randomUUID is available in MV3 service workers.
    const key = crypto.randomUUID();
    const storageKey = PRINT_STORAGE_PREFIX + key;
    await chrome.storage.session.set({
      [storageKey]: { html: message.html, filenameBase: message.filenameBase },
    });
    const url = chrome.runtime.getURL(`print.html?key=${encodeURIComponent(key)}`);
    await chrome.tabs.create({ url, active: true });
    bgLog('print tab opened:', url);
    return { success: true };
  } catch (err) {
    bgLog('print flow error:', err);
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ─── Message routes & worker startup ────────────────────────────────

export function buildBackgroundRoutes(): Routes {
  return {
    ...scrollBatchRoutes,
    ...graphqlBatchRoutes,
    XCLIPPER_CTX_URL: { trust: ['x-content'], handle: rememberContextUrl },
    // Single export asks for a post's MP4 URLs before it saves media locally.
    // The popup asks, and so does the in-page download (the post's button and
    // the right-click menu). This replays the user's captured X session. Only
    // this extension's own pages and its content script on x.com may ask, and
    // that page already has the same session.
    RESOLVE_VIDEO_URLS: {
      trust: ['extension-page', 'x-content'],
      handle: async (message: ResolveVideoUrlsRequest): Promise<ResolveVideoUrlsResponse> => ({
        urls: [...(await resolveVideoUrls(message.tweetId))],
      }),
    },
    // Single export asks for the full text of the posts X cut off at "Show
    // more". The content script asks, and the content script on each post's own
    // page answers. Answers are matched by post id, not by sender tab.
    RESOLVE_FULL_TEXT: { trust: ['x-content'], handle: (msg) => resolveFullText(msg) },
    FULL_TEXT_RESULT: { trust: ['x-content'], handle: receiveFullText },
    // The HTML goes into an extension page, so only our content script may send it.
    PDF_PRINT_REQUEST: { trust: ['x-content'], handle: printPdf },
    DOWNLOAD_MD: { trust: ['x-content', 'extension-page'], handle: handleDownloadMd },
  };
}

export function initBackground(): void {
  chrome.runtime.onInstalled.addListener(registerContextMenus);
  chrome.runtime.onStartup.addListener(registerContextMenus);
  chrome.contextMenus.onClicked.addListener(handleContextMenuClick);

  // Scroll DOM acquisition (ADR 0002) — registers its tab and alarm listeners.
  initScrollBatch();

  // Auto Full/Auto Fast (ADR 0003) — opt-in GraphQL acquisition; arms auth capture only
  // when the user has granted the optional webRequest permission. The popup and
  // xclipperGraphqlBatch() DevTools helper share this acquisition path.
  initGraphqlBatch();

  migrateTweet2mdSettings();
  chrome.runtime.onInstalled.addListener(migrateTweet2mdSettings);

  listen(buildBackgroundRoutes());
}
