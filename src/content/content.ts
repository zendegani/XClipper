import type {
  ScrollBatchItemResultMessage,
  DownloadRequest,
  DownloadResponse,
  ExtractedContent,
  ExtractResponse,
  FullTextResultMessage,
  ResolveFullTextRequest,
  ResolveFullTextResponse,
  ResolveVideoUrlsResponse,
  SingleExportClaimMessage,
  SingleExportDownloadMessage,
  SingleExportDownloadedMessage,
  SingleExportRequest,
  SingleExportResultMessage,
  SingleExportState,
} from '../types/messages';
import { SINGLE_EXPORT_PORT } from '../types/messages';
import { postProcess, markdownOptions, buildFilename } from '../shared/post-process';
import { docToExtracted } from '../shared/extracted-content';
import { renderMarkdown } from '../ast/render-markdown';
import { truncatedTweets } from '../ast/full-text';
import { resolveLocalVideo, type LocalVideoResult } from '../shared/local-video';
import { buildFormatExport, type ExportFormat } from '../shared/export-formats';
import { loadSettings, type Settings } from '../shared/settings';
import { buildObsidianUrl } from '../shared/obsidian';
import { recordExport } from '../shared/review-prompt';
import {
  SELECTORS,
  delay,
  extractTweetId,
  findGrokOriginalToggle,
  findOwnTweetText,
  getTweetStatusId,
  hasPostArticle,
  isArticlePage,
  isAutoTranslatedTextEl,
  queryPostArticles,
} from './dom';
import { domToAstWithHints } from './dom-to-ast';
import { resolveFullTextFromSsr } from './ssr-full-text';
import { extractTweetWithHints } from './tweet';
import { waitForArticle } from './wait';
import { exportPdf } from './pdf-export';

type AutoAction = 'download' | 'copy' | 'obsidian';

// ─── Main Extraction Entry Point ────────────────────────────────────

export async function extract(options?: {
  includeMetadata?: boolean;
  singleTweet?: boolean;
  // Fill in the posts X cut off at "Show more" (issue #184). Single export
  // only: Scroll batch and the full-text window itself pass false.
  fullText?: boolean;
}): Promise<ExtractResponse> {
  try {
    if (!window.location.pathname.includes('/status/')) {
      return {
        success: false,
        error: 'Not on an X.com status page. Navigate to a tweet or article first.',
      };
    }

    const isArticle = isArticlePage();
    const { doc, translatedIds } = isArticle
      ? domToAstWithHints()
      : await extractTweetWithHints({ singleTweet: options?.singleTweet });
    const data = docToExtracted(doc);
    if (options?.fullText !== false) await fillTruncatedText(data, translatedIds);

    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// Resolve the full text of every cut-off post (same-origin x-web SSR first,
// then background TweetDetail / post-page fallback) and re-render Markdown.
// A post neither path can fill keeps its preview and "Show more" link.
async function fillTruncatedText(
  data: ExtractedContent,
  translatedIds: ReadonlySet<string>
): Promise<void> {
  if (!data.body) return;
  const truncated = truncatedTweets(data.body).filter((t) => t.tweetId);
  if (truncated.length === 0) return;

  const posts = new Map(
    truncated.map((t) => [
      t.tweetId,
      {
        tweetId: t.tweetId,
        handle: t.author.handle,
        ...(translatedIds.has(t.tweetId) ? { translated: true } : {}),
      },
    ])
  );
  // On x-web, try resolving directly from the same-origin SSR HTML stream
  // first: it carries both `note_tweet` and `grok_translated_post_with_availability`
  // without opening popup windows (which macOS occlusion can pause) or needing
  // webRequest (#206). Fall back to background resolution for any post left over.
  const texts = document.querySelector(SELECTORS.tweetText)
    ? new Map<string, (typeof truncated)[number]['text']>()
    : await resolveFullTextFromSsr(window.location.pathname, [...posts.values()]);

  const remaining = [...posts.values()].filter((p) => !texts.has(p.tweetId));
  if (remaining.length > 0) {
    const request: ResolveFullTextRequest = {
      action: 'RESOLVE_FULL_TEXT',
      tweetId: data.tweetId,
      posts: remaining,
    };
    const response = await new Promise<ResolveFullTextResponse | undefined>((resolve) => {
      chrome.runtime.sendMessage(request, (r?: ResolveFullTextResponse) =>
        resolve(chrome.runtime.lastError ? undefined : r)
      );
    });
    for (const [id, text] of response?.texts ?? []) {
      if (!texts.has(id)) texts.set(id, text);
    }
  }
  let filled = 0;
  for (const tweet of truncated) {
    const text = texts.get(tweet.tweetId);
    // An empty text would replace the preview with nothing.
    if (!text?.length) continue;
    tweet.text = text;
    delete tweet.truncated;
    filled++;
  }
  if (filled > 0) data.markdown = renderMarkdown(data.body);
}

// ─── Message Listener ───────────────────────────────────────────────

chrome.runtime.onMessage.addListener((_message, _sender, sendResponse) => {
  if (_message.action === 'EXPORT_PDF') {
    runPdfExport().then(
      () => sendResponse({ success: true }),
      (err: unknown) => sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  }
  return false;
});

async function runPdfExport(): Promise<void> {
  await waitForArticle();
  const settings = await loadSettings();
  const includeEngagement = settings.inlineStats;
  const response = await extract({ includeMetadata: includeEngagement });
  if (!response.success || !response.data || !response.data.body) {
    throw new Error(response.error || 'PDF export: extraction failed');
  }
  const filename = buildFilename(response.data).replace(/\.md$/i, '');
  await exportPdf(response.data.body, filename, { includeEngagement });
}

// ─── Auto-extract bootstrap (#xclipper=download | #xclipper=copy) ───
// Triggered when the page is opened from the inline button or context menu.

// `copy-txt` precedes `copy` in the alternations so the longer token isn't
// captured/stripped as a bare `copy`.
const AUTO_MARKER_RE = /[#&]xclipper=(copy-txt|download|copy|obsidian|pdf|txt|html|json|csv|1)/;
const AUTO_SINGLE_MARKER_RE = /[#&]xclipper_single=1/;
const AUTO_MARKER_STRIP_RE = /[#&]xclipper(?:_single)?=(?:copy-txt|download|copy|obsidian|pdf|txt|html|json|csv|1)/g;

// Strip the marker from the URL so refreshes don't re-trigger the export.
function stripAutoMarker(): void {
  try {
    const cleanHash = window.location.hash.replace(AUTO_MARKER_STRIP_RE, '').replace(/^#$/, '');
    history.replaceState(null, '', window.location.pathname + window.location.search + (cleanHash || ''));
  } catch {
    // history API may be unavailable in some contexts; ignore
  }
}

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
async function sendDownload(msg: DownloadRequest): Promise<string | null> {
  const response = await new Promise<DownloadResponse | undefined>((resolve) => {
    chrome.runtime.sendMessage(msg, (r?: DownloadResponse) => {
      resolve(chrome.runtime.lastError ? undefined : r);
    });
  });
  if (response?.success) return null;
  return response?.error || chrome.i18n.getMessage('download_failed') || 'Download failed.';
}

// Same as the popup's localVideoAttachments: when the user picked Media, get
// the MP4 URLs of this post's videos, so they are saved next to the Markdown.
// On success, it re-renders data.markdown so the [▶ Video] link points at the
// local file.
async function resolvePostVideo(
  data: ExtractedContent,
  settings: Settings
): Promise<LocalVideoResult> {
  if (!settings.saveVideos || !data.body) return { status: 'none' };

  const result = await resolveLocalVideo(data.body, data.tweetId, (tweetId) =>
    new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { action: 'RESOLVE_VIDEO_URLS', tweetId },
        (r?: ResolveVideoUrlsResponse) => resolve(chrome.runtime.lastError ? [] : r?.urls ?? [])
      );
    })
  );
  if (result.status === 'resolved') {
    data.markdown = renderMarkdown(data.body, { includeVideoLinks: true });
  }
  return result;
}

let autoExtractInFlight = false;

async function autoExtract(
  action: AutoAction,
  opts: { allowClose?: boolean; singleTweet?: boolean } = {}
): Promise<void> {
  if (autoExtractInFlight) return;
  autoExtractInFlight = true;
  try {
    await runAutoExtract(action, opts);
  } finally {
    autoExtractInFlight = false;
  }
}

async function runAutoExtract(
  action: AutoAction,
  opts: { allowClose?: boolean; singleTweet?: boolean }
): Promise<void> {
  const allowClose = opts.allowClose !== false;
  const singleTweet = opts.singleTweet === true;

  stripAutoMarker();

  const article = await waitForArticle();
  if (!article) {
    showInPlaceToast(chrome.i18n.getMessage('error_reload') || 'Reload the page and try again.');
    return;
  }

  const settings = await loadSettings();

  // Need engagement data if either renderer wants it.
  const response = await extract({
    includeMetadata: settings.includeMetadata || settings.inlineStats,
    singleTweet,
  });
  if (!response.success || !response.data) {
    showInPlaceToast(response.error || chrome.i18n.getMessage('error_unexpected') || 'An unexpected error occurred.');
    return;
  }

  await finishMarkdownExport(response.data, action, settings, { allowClose });
}

// The last step of a Markdown export: post-process, then copy, open Obsidian,
// or download, and tell the user the result. The in-page flows and a popup
// export whose popup closed both end here. `zip` is the popup's Zip choice;
// the in-page flows don't offer one.
async function finishMarkdownExport(
  data: ExtractedContent,
  action: AutoAction,
  settings: Settings,
  opts: { allowClose: boolean; zip?: boolean }
): Promise<void> {
  const { allowClose } = opts;
  const shouldClose = allowClose && settings.closeTabAfterExport;

  const mdOptions = markdownOptions(settings, action);
  const video: LocalVideoResult = mdOptions.downloadImages
    ? await resolvePostVideo(data, settings)
    : { status: 'none' };
  const result = postProcess(data, {
    ...mdOptions,
    videoAttachments: video.status === 'resolved' ? video.attachments : undefined,
  });

  if (action === 'copy') {
    if (!(await copyText(result.markdown))) {
      showInPlaceToast(chrome.i18n.getMessage('copy_failed') || 'Couldn’t copy to the clipboard. Try again.');
      return;
    }
  } else if (action === 'obsidian') {
    // Obsidian reads the note from the clipboard. If the copy failed, opening
    // it would make a note out of whatever the clipboard held before.
    if (!(await copyText(result.markdown))) {
      showInPlaceToast(chrome.i18n.getMessage('obsidian_copy_failed') || 'Couldn’t copy the note to the clipboard, so Obsidian wasn’t opened. Try again.');
      return;
    }
    const vault = settings.obsidianVault.trim();
    const folder = settings.obsidianFolder.trim();
    const url = buildObsidianUrl(result.filename, vault, folder);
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
    void recordExport();
  } else {
    const downloadMsg: DownloadRequest = {
      action: 'DOWNLOAD_MD',
      content: result.markdown,
      filename: result.filename,
      images: result.images.length > 0 ? result.images : undefined,
      zip: opts.zip && result.images.length > 0,
    };
    // On failure, keep the tab open so the user can read the error.
    const error = await sendDownload(downloadMsg);
    if (error) {
      showInPlaceToast(error);
      return;
    }
    void recordExport();
  }

  // In-place runs (inline button / context menu on the current page) get a
  // brief toast since there's no popup UI or new tab to provide feedback.
  // Obsidian gets it in a new tab too: that tab stays open, and the toast is
  // the only sign the note replaced the user's clipboard.
  // A video that stays a link gets a toast in both flows, and the tab stays
  // open so the user can read it.
  const videoUnresolved = video.status === 'unresolved';
  if (videoUnresolved) {
    showInPlaceToast(
      chrome.i18n.getMessage('video_unresolved') ||
        'Video kept as a link — reload the post once, then export again.'
    );
  } else if (!allowClose || action === 'obsidian') {
    const key =
      action === 'copy' ? 'copied'
      : action === 'obsidian' ? 'obsidian_opened'
      : 'downloaded';
    const fallback =
      action === 'copy' ? 'Copied!'
      : action === 'obsidian' ? 'Note copied to clipboard. Opening Obsidian…'
      : 'Downloaded!';
    showInPlaceToast(chrome.i18n.getMessage(key) || fallback);
  }

  // The Obsidian flow navigates the tab to an `obsidian://` URL, which triggers
  // an OS-level "Open Obsidian.app?" prompt that the user must confirm. Closing
  // the tab here would dismiss that prompt before they can answer it, so the
  // close-after-export toggle is intentionally skipped for this action.
  if (shouldClose && action !== 'obsidian' && !videoUnresolved) {
    await delay(400);
    window.close();
  }
}

// Alternate single-export formats (TXT/HTML/JSON/CSV) for the context menu,
// reusing the popup's buildFormatExport so output matches the popup exactly.
// `copy-txt` puts plain text on the clipboard; the rest download a file.
function formatActionParams(
  raw: unknown
): { format: ExportFormat; mode: 'copy' | 'download' } | null {
  switch (raw) {
    case 'copy-txt': return { format: 'txt', mode: 'copy' };
    case 'txt': return { format: 'txt', mode: 'download' };
    case 'html': return { format: 'html', mode: 'download' };
    case 'json': return { format: 'json', mode: 'download' };
    case 'csv': return { format: 'csv', mode: 'download' };
    default: return null;
  }
}

async function autoExtractFormat(
  format: ExportFormat,
  mode: 'copy' | 'download',
  opts: { allowClose?: boolean; singleTweet?: boolean } = {}
): Promise<void> {
  if (autoExtractInFlight) return;
  autoExtractInFlight = true;
  try {
    await runAutoExtractFormat(format, mode, opts);
  } finally {
    autoExtractInFlight = false;
  }
}

async function runAutoExtractFormat(
  format: ExportFormat,
  mode: 'copy' | 'download',
  opts: { allowClose?: boolean; singleTweet?: boolean }
): Promise<void> {
  const allowClose = opts.allowClose !== false;
  const singleTweet = opts.singleTweet === true;

  stripAutoMarker();

  const article = await waitForArticle();
  if (!article) {
    showInPlaceToast(chrome.i18n.getMessage('error_reload') || 'Reload the page and try again.');
    return;
  }

  const settings = await loadSettings();
  // Always request metadata so CSV/JSON/HTML have engagement counts available
  // regardless of the toggles — mirrors the popup's runFormatExport.
  const response = await extract({ includeMetadata: true, singleTweet });
  if (!response.success || !response.data) {
    showInPlaceToast(response.error || chrome.i18n.getMessage('error_unexpected') || 'An unexpected error occurred.');
    return;
  }

  await finishFormatExport(response.data, format, mode, settings, { allowClose });
}

// The last step of a TXT / HTML / JSON / CSV export.
async function finishFormatExport(
  data: ExtractedContent,
  format: ExportFormat,
  mode: 'copy' | 'download',
  settings: Settings,
  opts: { allowClose: boolean }
): Promise<void> {
  const { allowClose } = opts;
  const obsidianFriendly = settings.obsidianFriendly;
  const frontmatterFields = obsidianFriendly
    ? settings.frontmatterFieldsObsidian
    : settings.frontmatterFields;
  const exported = buildFormatExport(format, data, {
    includeEngagement: settings.inlineStats,
    obsidianFriendly,
    frontmatterFields,
    obsidianTagsTemplate: settings.obsidianTagsTemplate.trim(),
    includeMetadata: settings.includeMetadata,
  });
  const filename = buildFilename(data, settings.filenameTemplate.trim()).replace(
    /\.md$/i,
    `.${exported.ext}`
  );

  if (mode === 'copy') {
    if (!(await copyText(exported.content))) {
      showInPlaceToast(chrome.i18n.getMessage('copy_failed') || 'Couldn’t copy to the clipboard. Try again.');
      return;
    }
  } else {
    const downloadMsg: DownloadRequest = {
      action: 'DOWNLOAD_MD',
      content: exported.content,
      filename,
      mime: exported.mime,
    };
    const error = await sendDownload(downloadMsg);
    if (error) {
      showInPlaceToast(error);
      return;
    }
  }
  void recordExport();

  if (!allowClose) {
    const key = mode === 'copy' ? 'copied' : 'downloaded';
    const fallback = mode === 'copy' ? 'Copied!' : 'Downloaded!';
    showInPlaceToast(chrome.i18n.getMessage(key) || fallback);
  }

  if (allowClose && settings.closeTabAfterExport) {
    await delay(400);
    window.close();
  }
}

const autoMatch = window.location.hash.match(AUTO_MARKER_RE);
if (autoMatch) {
  const raw = autoMatch[1];
  const fmt = formatActionParams(raw);
  if (raw === 'pdf') {
    // PDF runs its own pipeline (AST → HTML → html2pdf) without the
    // markdown/postProcess flow that the other actions share.
    stripAutoMarker();
    runPdfExport().then(() => void recordExport()).catch((err) => console.error('XClipper PDF export failed:', err));
  } else if (fmt) {
    const singleTweet = AUTO_SINGLE_MARKER_RE.test(window.location.hash);
    autoExtractFormat(fmt.format, fmt.mode, { singleTweet });
  } else {
    const action: AutoAction =
      raw === 'copy' ? 'copy' : raw === 'obsidian' ? 'obsidian' : 'download';
    const singleTweet = AUTO_SINGLE_MARKER_RE.test(window.location.hash);
    autoExtract(action, { singleTweet });
  }
}

// ─── Batch extraction (#xclipper=batch) ─────────────────────────────
// The hidden worker tab opened by the background batch orchestrator
// (ADR 0002) lands here. Extract with the user's saved settings, finalize the
// markdown locally, and report back — the background owns the queue, the
// throttle, and the folder sink. Errors are reported too, so the orchestrator
// can skip-and-record instead of waiting for its timeout.

const BATCH_MARKER_RE = /[#&]xclipper=batch/;

// X serves a login or rate-limit wall (not the tweet) when the session expires
// or a batch has been navigating permalinks too fast. These are session-level
// problems, not per-item ones, so the orchestrator pauses the whole job (ADR
// 0002 #7) rather than recording a failure and pressing on. Only consulted when
// no <article> rendered — a deleted/withheld tweet ("unavailable"/"doesn't
// exist") also has no article but uses different copy, so it stays a per-item
// skip and returns null here. The full-text window checks it too, to give up
// on such a wall at once.
function detectBatchInterstitial(scope = '#react-root, main'): string | null {
  if (/^\/(i\/flow\/login|login|account\/access)/.test(window.location.pathname)) {
    return 'Signed out of X';
  }
  if (document.querySelector('input[autocomplete="username"], input[name="text"][autocapitalize="none"]')) {
    return 'X is asking you to sign in';
  }
  const text = (document.querySelector(scope)?.textContent || '').toLowerCase();
  if (text.includes('rate limit') || text.includes('try reloading')) {
    return 'X is rate-limiting';
  }
  return null;
}

async function runBatchExtract(): Promise<void> {
  let msg: ScrollBatchItemResultMessage;
  try {
    const tWait0 = performance.now();
    const article = await waitForArticle();
    const waitMs = Math.round(performance.now() - tWait0);
    if (!article) {
      const interstitial = detectBatchInterstitial();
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

if (BATCH_MARKER_RE.test(window.location.hash)) {
  runBatchExtract();
}

// ─── Full-text window (#xclipper=fulltext) ──────────────────────────
// The background opens a cut-off post's own page here, where X shows it in
// full, and waits for its text (resolve-full-text.ts). No text when the page
// didn't show the post, or still shows it cut off.

// Shorter than waitForArticle's 15 s: someone is waiting on this export, and
// the post's own page normally shows it within a few seconds.
const FULL_TEXT_WAIT_MS = 8000;

// When the user clicked "Show original" on a truncated post and we had to open
// its own page to get the full text (`#xclipper=fulltext&original=1`), x-web
// SSR-renders the post auto-translated before React hydrates the toggle
// button's click handler. Re-query the live DOM and retry clicking until `lang`
// appears on the post text (#206). Returns false if the post stayed
// auto-translated when the budget expired so the caller keeps the original preview.
const ORIGINAL_TOGGLE_TIMEOUT_MS = 5000;
const ORIGINAL_CLICK_RETRY_MS = 300;

async function ensureOriginalInFullTextTab(deadline: number): Promise<boolean> {
  const focalId = extractTweetId();
  const findFocal = () =>
    queryPostArticles().find((a) => getTweetStatusId(a) === focalId) ?? hasPostArticle();

  let lastClick = 0;
  while (Date.now() < deadline) {
    const focal = findFocal();
    if (!focal) return true;
    const textEl = findOwnTweetText(focal);
    if (!textEl || !isAutoTranslatedTextEl(textEl)) return true;
    const toggleBtn = findGrokOriginalToggle(textEl);
    if (!toggleBtn) return true;
    const now = Date.now();
    if (now - lastClick >= ORIGINAL_CLICK_RETRY_MS) {
      toggleBtn.click();
      lastClick = now;
    }
    const updated = findOwnTweetText(findFocal() ?? focal);
    if (!updated || !isAutoTranslatedTextEl(updated)) return true;
    await delay(50);
  }
  const finalFocal = findFocal();
  const finalText = finalFocal ? findOwnTweetText(finalFocal) : null;
  return !finalText || !isAutoTranslatedTextEl(finalText);
}

async function runFullTextExtract(wantOriginal: boolean): Promise<void> {
  const msg: FullTextResultMessage = { action: 'FULL_TEXT_RESULT', tweetId: extractTweetId() };
  // Answer at once on a sign-in or rate-limit page rather than wait it out.
  const start = Date.now();
  let shown = false;
  while (Date.now() - start < FULL_TEXT_WAIT_MS) {
    if (hasPostArticle()) {
      shown = true;
      break;
    }
    // Only the main column: the sidebar can say "Try reloading" on a normal
    // page, and here we check before the post has had time to show.
    if (detectBatchInterstitial('[data-testid="primaryColumn"], main')) break;
    await delay(200);
  }
  if (shown) {
    // Keep total wait within fromPostPages's 12 s PAGE_TIMEOUT_MS.
    const toggleDeadline = Math.min(Date.now() + ORIGINAL_TOGGLE_TIMEOUT_MS, start + 10000);
    const ready = !wantOriginal || (await ensureOriginalInFullTextTab(toggleDeadline));
    if (ready) {
      const response = await extract({ singleTweet: true, fullText: false });
      const post = response.data?.body?.body;
      if (post?.type === 'tweet' && !post.truncated) msg.text = post.text;
    }
  }
  try {
    window.stop();
  } catch {
    // ignore
  }
  chrome.runtime.sendMessage(msg);
}

if (/[#&]xclipper=fulltext/.test(window.location.hash)) {
  runFullTextExtract(/[#&]original=1(?:&|$)/.test(window.location.hash));
}

// ─── In-place toast ─────────────────────────────────────────────────

function showInPlaceToast(text: string): void {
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

// ─── In-place triggers (same-tab extraction) ────────────────────────
// Used when the user clicks the inline button or context menu while
// already on the tweet's permalink page — no point opening a new tab.

function coerceAutoAction(raw: unknown): AutoAction {
  return raw === 'copy' ? 'copy' : raw === 'obsidian' ? 'obsidian' : 'download';
}

window.addEventListener('xclipper:autoextract', (e: Event) => {
  const detail = (e as CustomEvent).detail as
    | { action?: string; single?: boolean }
    | undefined;
  autoExtract(coerceAutoAction(detail?.action), {
    allowClose: false,
    singleTweet: detail?.single === true,
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.action === 'XCLIPPER_AUTOEXTRACT') {
    const fmt = formatActionParams(msg.subAction);
    if (msg.subAction === 'pdf') {
      // PDF uses its own AST → HTML → print pipeline, not the markdown flow.
      runPdfExport()
        .then(() => sendResponse({ ok: true }))
        .catch((err: unknown) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
    } else if (fmt) {
      autoExtractFormat(fmt.format, fmt.mode, {
        allowClose: false,
        singleTweet: msg.single === true,
      }).then(() => sendResponse({ ok: true }));
    } else {
      autoExtract(coerceAutoAction(msg.subAction), {
        allowClose: false,
        singleTweet: msg.single === true,
      }).then(() => sendResponse({ ok: true }));
    }
    return true;
  }
  return false;
});

// ─── Popup export (issue #191) ──────────────────────────────────────
// While the popup is open, it does the last step itself: a content script
// can't write the clipboard while the popup has the focus. When the popup
// closes before it claims that step, Chrome stops the popup's code, so the
// content script does the step here and shows the result in a toast.

interface PopupExport {
  request: SingleExportRequest;
  // The popup that asked. null when it closed before it claimed the last step.
  owner: chrome.runtime.Port | null;
  data?: ExtractedContent;
  // The popup claimed the export with SINGLE_EXPORT_DOWNLOAD, and the
  // background has not answered yet.
  downloading?: boolean;
}

let popupExport: PopupExport | null = null;
const popupPorts = new Set<chrome.runtime.Port>();

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== SINGLE_EXPORT_PORT) return;
  popupPorts.add(port);
  // A popup opened again during an export must not show its idle state.
  if (popupExport) {
    const state: SingleExportState = { action: 'SINGLE_EXPORT_STATE', busy: popupExport.request.target };
    port.postMessage(state);
  }
  port.onMessage.addListener((msg: SingleExportRequest | SingleExportClaimMessage | SingleExportDownloadMessage) => {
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
});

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
  const { settings, format } = request;
  // Same metadata choice as runAutoExtract and runAutoExtractFormat: Markdown
  // needs it only if a renderer wants it; the other formats always get it.
  const response = await extract({
    includeMetadata: format === 'md' ? settings.includeMetadata || settings.inlineStats : true,
  });
  if (job.owner) {
    if (response.success && response.data) job.data = response.data;
    else if (popupExport === job) popupExport = null;
    const msg: SingleExportResultMessage = { action: 'SINGLE_EXPORT_RESULT', response };
    job.owner.postMessage(msg);
    return;
  }
  if (!response.success || !response.data) {
    showInPlaceToast(response.error || chrome.i18n.getMessage('error_unexpected') || 'An unexpected error occurred.');
    endPopupExport(job);
    return;
  }
  await finishPopupExport(job, response.data);
}

async function finishPopupExport(job: PopupExport, data: ExtractedContent): Promise<void> {
  const { target, format, settings } = job.request;
  try {
    if (target === 'obsidian' || format === 'md') {
      await finishMarkdownExport(data, target, settings, { allowClose: false, zip: settings.batchZip });
    } else {
      await finishFormatExport(data, format, target, settings, { allowClose: false });
    }
  } finally {
    endPopupExport(job);
  }
}

// The popup's own download. The export stays busy until the background
// answers, so a popup opened again in the meantime sees it.
async function downloadForPopup(port: chrome.runtime.Port, request: DownloadRequest): Promise<void> {
  const job = popupExport?.owner === port ? popupExport : null;
  if (job) job.downloading = true;
  const error = await sendDownload(request);
  if (job && !job.owner) {
    // The popup closed while the background worked.
    showInPlaceToast(error ?? (chrome.i18n.getMessage('downloaded') || 'Downloaded!'));
    if (!error) void recordExport();
  } else {
    const msg: SingleExportDownloadedMessage = { action: 'SINGLE_EXPORT_DOWNLOADED', error };
    port.postMessage(msg);
  }
  if (job) endPopupExport(job);
}

function endPopupExport(job: PopupExport): void {
  if (popupExport !== job) return;
  popupExport = null;
  const state: SingleExportState = { action: 'SINGLE_EXPORT_STATE', busy: null };
  for (const port of popupPorts) port.postMessage(state);
}
