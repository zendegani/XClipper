// Background file Delivery: owns the low-level startFileDownload primitive
// (shared by Single Delivery, Batch sink, and debug TweetDetail dumps) and
// Single DOWNLOAD_MD execution (loose file + allowlisted media or one Single
// .zip archive). Batch planning and Batch zip rules stay in batch-sink.ts.

import type { DownloadRequest, DownloadResponse } from '../types/messages';
import { loadSettings } from '../shared/settings';
import { isAllowedImageUrl, sanitizeFilePath } from './security';
import { buildZip, zipDataUrl, type ZipEntry } from './zip';

// The one place a file download starts. Firefox refuses data: URLs here, and
// throws on refused options where Chrome sets lastError. Its background is an
// event page with URL.createObjectURL, so there a data: URL becomes a blob: URL,
// revoked once the download ends; Chrome's service worker has no
// createObjectURL and keeps the data: URL. Never rejects. onEnd runs once the
// file is written or interrupted.
export async function startFileDownload(
  options: chrome.downloads.DownloadOptions,
  onEnd: () => void = () => {}
): Promise<{ downloadId: number } | { error: string }> {
  let blobUrl: string | undefined;
  const release = (): void => {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  };
  try {
    if (options.url.startsWith('data:') && typeof URL.createObjectURL === 'function') {
      blobUrl = URL.createObjectURL(await (await fetch(options.url)).blob());
    }
    return await new Promise((resolve) => {
      chrome.downloads.download(blobUrl ? { ...options, url: blobUrl } : options, (id) => {
        const error = chrome.runtime.lastError?.message;
        if (error || id === undefined) {
          release();
          return resolve({ error: error ?? 'Download did not start' });
        }
        const onChanged = (delta: chrome.downloads.DownloadDelta): void => {
          const state = delta.state?.current;
          if (delta.id === id && (state === 'complete' || state === 'interrupted')) {
            chrome.downloads.onChanged.removeListener(onChanged);
            release();
            onEnd();
          }
        };
        chrome.downloads.onChanged.addListener(onChanged);
        resolve({ downloadId: id });
      });
    });
  } catch (err) {
    release();
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Media bytes for the single-export archive. Returns null instead of throwing:
// one expired media URL must not cost the user the whole export, so the caller
// skips that entry and packs the rest. Nothing extra is needed permission-wise
// — twimg.com reflects the extension origin in Access-Control-Allow-Origin.
async function fetchMediaBytes(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

function isAllowedMediaEntry(
  img: unknown
): img is { url: string; filename: string } {
  return (
    Boolean(img) &&
    typeof img === 'object' &&
    typeof (img as { url?: unknown }).url === 'string' &&
    typeof (img as { filename?: unknown }).filename === 'string' &&
    isAllowedImageUrl((img as { url: string }).url)
  );
}

// Single-export "Zip files" packing: one post becomes one archive holding the
// Markdown and the media it references. Entry names go through the same
// sanitizeFilePath the loose-file path uses, so zipped and unzipped layouts match.
async function buildSingleZipEntries(
  message: Pick<DownloadRequest, 'content' | 'filename' | 'images'>
): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [{ name: sanitizeFilePath(message.filename), content: message.content }];
  const taken = new Set(entries.map((e) => e.name));

  for (const img of message.images ?? []) {
    if (!isAllowedMediaEntry(img)) continue;

    const name = sanitizeFilePath(img.filename);
    if (taken.has(name)) continue;

    const bytes = await fetchMediaBytes(img.url);
    if (!bytes) continue; // fetch failed — skip this one, keep the rest

    entries.push({ name, content: bytes });
    taken.add(name);
  }

  return entries;
}

// Resolves, never rejects: a download that the browser refuses is an expected
// { success: false } answer, not a handler failure for the router to log.
async function downloadAsResponse(
  options: chrome.downloads.DownloadOptions
): Promise<DownloadResponse> {
  const r = await startFileDownload(options);
  return 'error' in r ? { success: false, error: r.error } : { success: true, downloadId: r.downloadId };
}

export async function handleDownloadMd(message: DownloadRequest): Promise<DownloadResponse> {
  // Prepend the user-configured subfolder before sanitization so the
  // existing `..` / leading-slash / illegal-char stripping in
  // `sanitizeFilePath` applies to the combined path too.
  const settings = await loadSettings();
  const folder = typeof settings.downloadFolder === 'string' ? settings.downloadFolder : '';
  const prefix = folder ? folder + '/' : '';

  // Zip mode: the media goes inside the archive rather than beside it, so
  // the bytes are fetched here instead of handed to chrome.downloads.
  if (message.zip) {
    const entries = await buildSingleZipEntries(message);
    const zipFilename = message.filename.replace(/\.[^./]+$/, '') + '.zip';
    return downloadAsResponse({
      url: zipDataUrl(buildZip(entries)),
      filename: sanitizeFilePath(prefix + zipFilename),
      saveAs: false,
    });
  }

  // First kick off any required loose media downloads fire-and-forget so one
  // bad media file never delays or fails the main file, while inheriting
  // startFileDownload's try/catch and lastError guard.
  for (const img of message.images ?? []) {
    if (!isAllowedMediaEntry(img)) continue;

    void startFileDownload({
      url: img.url,
      filename: sanitizeFilePath(prefix + img.filename),
      saveAs: false,
    });
  }

  const mime = message.mime || 'text/markdown';
  const dataUrl = `data:${mime};charset=utf-8,` + encodeURIComponent(message.content);

  return downloadAsResponse({
    url: dataUrl,
    filename: sanitizeFilePath(prefix + message.filename),
    saveAs: false,
  });
}
