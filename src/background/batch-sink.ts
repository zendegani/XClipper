// Shared batch output (ADR 0002 #11, generalized for ADR 0003): the rules,
// the render, folder naming, and the per-run sink for every engine — only
// acquisition differs.
//
// planBatch decides what a run writes; batchFolderName derives the run folder;
// renderItem and itemFiles turn one post's AST into its files (pure, so the
// rules are testable without chrome); openRun(plan, folder, storedItems?)
// creates a per-run sink owning filename collisions, the zip buffer, the
// incomplete-stub folder, data.json, the Compilation, and recordExport().
// Scroll (scroll-batch.ts) and Auto Full/Auto Fast (graphql-batch.ts) share it
// unchanged; Scroll reopens a run after a service-worker restart by passing in
// its stored items.

import type { Document } from '../ast/types';
import { renderDigest } from '../ast/render-digest';
import { renderMarkdown } from '../ast/render-markdown';
import { docToExtracted } from '../shared/extracted-content';
import { renderPdfHtmlMany } from '../ast/render-pdf-html';
import { recordExport } from '../shared/review-prompt';
import type { BatchFormat, BatchOutput, Settings } from '../shared/settings';
import {
  buildFormatExport,
  buildCsvTable,
  markdownToPlainText,
  type ExportFormat,
  type FormatOptions,
} from '../shared/export-formats';
import {
  markdownOptions,
  postProcess,
  resolveDownloadImages,
  type PostProcessOptions,
  type PostProcessResult,
} from '../shared/post-process';
import { videoAttachments } from '../shared/local-video';
import type { BatchFailure } from './batch-state';
import { isAllowedImageUrl, sanitizeFilePath } from './security';
import { buildZip, zipDataUrl, type ZipEntry } from './zip';

export interface StoredItem {
  url: string;
  filename: string;
  doc: Document;
}

interface BuiltFile {
  content: string;
  mime: string;
  ext: string;
}

// The job-level fields the data.json manifest records (decoupled from ScrollBatchJob).
export interface FinalizeMeta {
  jobId: string;
  status: string;
  completed?: number;
  failures?: BatchFailure[];
}

// Every output decision for one batch run, made once from the settings at its
// start. All engines plan through here, so Scroll and Auto Full/Auto Fast can't drift
// apart on which files a run writes (#136). JSON-serializable: a Scroll job
// keeps it in storage so a service-worker restart resumes with the same plan.
export interface BatchPlan {
  format: BatchFormat;
  // CSV is metadata-only — a per-item CSV is a one-row file — so a CSV run is
  // always one combined file, whatever grouping the user picked.
  output: BatchOutput;
  // Pack the per-item files into one archive. Local images turn it off for
  // Markdown: image bytes can't be fetched into the zip.
  zip: boolean;
  // Save each post's MP4s next to its Markdown. Only a per-item Markdown file
  // links them; saveVideos is the Media position of the save-locally control.
  localVideo: boolean;
  markdown: PostProcessOptions;
  formatOptions: FormatOptions;
}

export function planBatch(settings: Settings, format: BatchFormat, output: BatchOutput): BatchPlan {
  const out = format === 'csv' ? 'combined' : output;
  const localImages = resolveDownloadImages('download', settings.downloadImages);
  return {
    format,
    output: out,
    zip: settings.batchZip && out !== 'combined' && !(localImages && format === 'md'),
    localVideo: out !== 'combined' && format === 'md' && settings.saveVideos && localImages,
    markdown: markdownOptions(settings, 'download'),
    formatOptions: {
      includeEngagement: settings.inlineStats,
      obsidianFriendly: settings.obsidianFriendly,
      frontmatterFields: settings.obsidianFriendly ? settings.frontmatterFieldsObsidian : settings.frontmatterFields,
      obsidianTagsTemplate: settings.obsidianTagsTemplate,
      includeMetadata: settings.includeMetadata,
    },
  };
}

export function writesLooseFiles(plan: BatchPlan): boolean {
  return plan.output !== 'combined' && !plan.zip;
}

// A file a batch writes, relative to the run folder: text it carries itself,
// or a remote image/video Chrome fetches.
export type OutFile = { path: string; content: string; mime: string } | { path: string; url: string };

// The one place a batch post's Markdown is made, for every engine. Its file
// name comes from here too, before the caller de-duplicates it. Videos must
// already carry their MP4s (Auto Full/Auto Fast maps them; Scroll resolves them first).
export function renderItem(doc: Document, plan: BatchPlan): PostProcessResult {
  return postProcess(docToExtracted(doc, plan.localVideo ? { includeVideoLinks: true } : undefined), {
    ...plan.markdown,
    videoAttachments: plan.localVideo ? videoAttachments(doc) : undefined,
  });
}

// One post's files under its de-duplicated name. Markdown brings its local
// images and videos; other formats are derived from the AST and carry none.
export function itemFiles(
  doc: Document,
  rendered: Pick<PostProcessResult, 'markdown' | 'images'>,
  filename: string,
  plan: BatchPlan
): OutFile[] {
  if (plan.format === 'md') {
    return [
      ...rendered.images.map((img) => ({ path: img.filename, url: img.url })),
      { path: filename, content: rendered.markdown, mime: 'text/markdown' },
    ];
  }
  const built = buildFormatExport(plan.format as ExportFormat, docToExtracted(doc), plan.formatOptions);
  return [{ path: filename.replace(/\.md$/i, '') + '.' + built.ext, content: built.content, mime: built.mime }];
}

// One combined file for the whole batch in the chosen format.
function buildCombined(format: BatchFormat, docs: Document[], opts: FormatOptions): BuiltFile {
  switch (format) {
    case 'md':
      return { content: renderDigest(docs), mime: 'text/markdown', ext: 'md' };
    case 'txt':
      return {
        content: docs.map((d) => markdownToPlainText(renderMarkdown(d))).join('\n\n---\n\n') + '\n',
        mime: 'text/plain',
        ext: 'txt',
      };
    case 'html':
      return {
        content: renderPdfHtmlMany(docs, { includeEngagement: opts.includeEngagement }),
        mime: 'text/html',
        ext: 'html',
      };
    case 'json':
      return { content: JSON.stringify(docs, null, 2), mime: 'application/json', ext: 'json' };
    case 'csv':
      return { content: buildCsvTable(docs.map((doc) => docToExtracted(doc)), opts), mime: 'text/csv', ext: 'csv' };
  }
}

// Download pacing: a big batch can fire thousands of downloads (an Auto Fast
// run alone writes 1000s of files, plus images). Unthrottled, they all hit
// Chrome's browser process at once — data-URL decode, downloads-UI updates,
// history-DB inserts, disk writes — and the whole browser janks until the
// queue drains. A small in-flight cap lets disk/network set the pace while
// Chrome stays responsive. Failures resolve rather than reject — a batch never
// dies on one bad file, matching the old fire-and-forget behavior.
const MAX_INFLIGHT_DOWNLOADS = 8;
let inflight = 0;
const waiting: (() => void)[] = [];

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

function downloadThrottled(options: chrome.downloads.DownloadOptions): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      inflight--;
      resolve();
      waiting.shift()?.();
    };
    const start = (): void => {
      inflight++;
      void startFileDownload(options, finish).then((r) => {
        if ('error' in r) finish();
      });
    };
    if (inflight < MAX_INFLIGHT_DOWNLOADS) start();
    else waiting.push(start);
  });
}

// Generic data-URL download into the job folder. Used for the Markdown items,
// the alternate per-item formats, and the combined file. Resolves once the
// file is written (or failed), so callers get backpressure.
export async function downloadData(folder: string, filename: string, content: string, mime: string): Promise<void> {
  await downloadThrottled({
    url: `data:${mime};charset=utf-8,` + encodeURIComponent(content),
    filename: sanitizeFilePath(`${folder}/${filename}`),
    saveAs: false,
  });
}

// Download one post's files into the run folder. Resolves once all of them
// are written (or failed), so callers get backpressure.
async function writeFiles(folder: string, files: OutFile[]): Promise<void> {
  await Promise.all(
    files.map((f) => {
      if ('content' in f) return downloadData(folder, f.path, f.content, f.mime);
      if (!isAllowedImageUrl(f.url)) return undefined;
      return downloadThrottled({ url: f.url, filename: sanitizeFilePath(`${folder}/${f.path}`), saveAs: false });
    })
  );
}

// Zip sink: every per-item file in one archive — a single download instead of
// one shelf entry per post. data.json and the combined file stay separate
// (they're one download each already). Only text files go in: a zip plan never
// saves media locally (planBatch), since image and video bytes can't be
// fetched into the archive.
async function downloadZipArchive(folder: string, files: OutFile[]): Promise<void> {
  const entries: ZipEntry[] = files.flatMap((f) => ('content' in f ? [{ name: f.path, content: f.content }] : []));
  if (entries.length === 0) return;
  const d = new Date();
  const stamp =
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}` + String(d.getDate()).padStart(2, '0');
  await downloadThrottled({
    url: zipDataUrl(buildZip(entries, d)),
    filename: sanitizeFilePath(`${folder}/x-files-${stamp}.zip`),
    saveAs: false,
  });
}

// JSON sink (ADR 0002 #11): one data.json per job with metadata, failures, and
// every successful item's AST. Written for cancelled jobs too — partial is
// honest since the matching files are already on disk.
async function writeJsonManifest(
  folder: string,
  meta: Required<FinalizeMeta>,
  items: StoredItem[]
): Promise<void> {
  const manifest = {
    generator: 'xclipper-batch',
    jobId: meta.jobId,
    exportedAt: new Date().toISOString(),
    status: meta.status,
    completed: meta.completed,
    failures: meta.failures,
    items,
  };
  await downloadThrottled({
    url: 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(manifest, null, 2)),
    filename: sanitizeFilePath(`${folder}/data.json`),
    saveAs: false,
  });
}

// Combined sink: one file for the whole batch in the chosen format —
// x-compilation-<date>.<ext>. Written when output is 'both'/'combined' (and
// always for CSV, which has no per-item form).
async function writeCombined(folder: string, plan: BatchPlan, docs: Document[]): Promise<void> {
  const built = buildCombined(plan.format, docs, plan.formatOptions);
  const d = new Date();
  const stamp =
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}` + String(d.getDate()).padStart(2, '0');
  await downloadData(folder, `x-compilation-${stamp}.${built.ext}`, built.content, built.mime);
}

// Subfolder for items whose thread/article expansion was cut short by X's rate
// limit — written as root-only stubs, un-ledgered, and kept out of data.json
// and the Compilation so a re-run completes them (issue #81).
export const INCOMPLETE_SUBFOLDER = '_incomplete_rerun_to_complete';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// Per-run Downloads subfolder name, optionally under the user's downloadFolder.
export function batchFolderName(now: Date, downloadFolder = ''): string {
  const base =
    `xclipper-batch-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}` +
    `-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  const prefix = downloadFolder.trim();
  return prefix ? `${prefix}/${base}` : base;
}

// foo.md → foo-2.md, foo-3.md… until unused. `used` entries are lowercased;
// comparison is case-insensitive so "Foo.md" and "foo.md" collide (the
// downloads folder may sit on a case-insensitive filesystem).
export function uniqueFilename(used: readonly string[], filename: string): string {
  const taken = new Set(used);
  if (!taken.has(filename.toLowerCase())) return filename;
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : '';
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export interface WriteOptions {
  sourceUrl?: string;
  // Optional persistence hook for Scroll (chrome.storage.session). Returning
  // false (e.g. session quota) omits the item from data.json/zip and falls back
  // to a loose download so the post is neither lost on restart nor duplicated.
  persist?: (item: StoredItem) => Promise<boolean>;
}

export interface BatchRunSummary {
  exported: number;
  incomplete: number;
  folder: string;
}

export interface BatchRunSink {
  write(doc: Document, opts?: WriteOptions): Promise<StoredItem>;
  quarantine(doc: Document): Promise<void>;
  finalize(meta: FinalizeMeta): Promise<BatchRunSummary>;
}

// Per-run stateful batch sink shared by Scroll and GraphQL batch. Owns filename
// collision suffixes, the zip buffer, the incomplete-stub folder, data.json,
// the Compilation, and recordExport(). Scroll reopens a run after an MV3
// service-worker restart by passing in its previously stored items (ADR 0002).
export function openRun(
  plan: BatchPlan,
  folder: string,
  storedItems: readonly StoredItem[] = []
): BatchRunSink {
  const items: StoredItem[] = [...storedItems];
  const usedFilenames: string[] = storedItems.map((i) => i.filename.toLowerCase());
  const stubFilenames: string[] = [];
  const zipFiles: OutFile[] = plan.zip
    ? storedItems.flatMap((i) => itemFiles(i.doc, renderItem(i.doc, plan), i.filename, plan))
    : [];
  let incomplete = 0;

  // Render, filename dedup, and file generation run synchronously before any
  // state mutation or await so failures stay atomic and concurrent streamed
  // writes cannot race on filenames or item ordering.
  async function write(doc: Document, opts?: WriteOptions): Promise<StoredItem> {
    const result = renderItem(doc, plan);
    const filename = uniqueFilename(usedFilenames, result.filename);
    const files = plan.output === 'combined' ? [] : itemFiles(doc, result, filename, plan);
    const item: StoredItem = { url: opts?.sourceUrl ?? doc.metadata.sourceUrl, filename, doc };
    usedFilenames.push(filename.toLowerCase());

    if (opts?.persist) {
      const stored = await opts.persist(item);
      if (!stored) {
        if (files.length > 0) await writeFiles(folder, files);
        return item;
      }
    }

    items.push(item);
    if (files.length > 0) {
      if (plan.zip) zipFiles.push(...files);
      else await writeFiles(folder, files);
    }
    return item;
  }

  async function quarantine(doc: Document): Promise<void> {
    const result = renderItem(doc, plan);
    const filename = uniqueFilename(stubFilenames, result.filename);
    const files = plan.output === 'combined' ? [] : itemFiles(doc, result, filename, plan);
    stubFilenames.push(filename.toLowerCase());
    incomplete++;
    if (files.length === 0) return;
    if (plan.zip) {
      zipFiles.push(...files.map((f) => ({ ...f, path: `${INCOMPLETE_SUBFOLDER}/${f.path}` })));
      return;
    }
    await writeFiles(`${folder}/${INCOMPLETE_SUBFOLDER}`, files);
  }

  async function finalize(meta: FinalizeMeta): Promise<BatchRunSummary> {
    if (plan.zip) await downloadZipArchive(folder, zipFiles);
    const completed = meta.completed ?? items.length;
    const failures = meta.failures ?? [];
    if (items.length > 0) {
      await writeJsonManifest(folder, { jobId: meta.jobId, status: meta.status, completed, failures }, items);
      if (plan.output === 'both' || plan.output === 'combined') {
        await writeCombined(folder, plan, items.map((i) => i.doc));
      }
    }
    // A whole batch counts as one export toward the review prompt (not per file).
    if (items.length > 0 || completed > 0) void recordExport();
    return { exported: items.length, incomplete, folder };
  }

  return { write, quarantine, finalize };
}
