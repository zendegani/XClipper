// Shared Single-export Delivery module (issue #218), the single-export
// counterpart of batch-sink.ts.
//
// Owns every delivery rule shared by the popup and the content script:
//   - local-video resolution and Markdown re-render (Media mode)
//   - postProcess and markdownOptions for Markdown / Add to Obsidian
//   - buildFormatExport and filename extension swap for TXT / HTML / JSON / CSV
//   - the zip-only-with-media rule for single-post Markdown downloads
//   - the clipboard-before-Obsidian guard (never open Obsidian if copy failed)
//   - reporting unresolved videos without failing the export
//
// Never touches the DOM, chrome.* APIs, or user-facing notifications: adapters
// supply a DeliveryHost for side effects and render DeliveryResult their own
// way (popup status bar, in-page toast).

import { renderMarkdown } from '../ast/render-markdown';
import type { DownloadRequest, ExtractedContent } from '../types/messages';
import { buildFormatExport, type ExportFormat } from './export-formats';
import { resolveLocalVideo, type LocalVideoResult, type Mp4Resolver } from './local-video';
import { buildObsidianUrl } from './obsidian';
import { buildFilename, markdownOptions, postProcess } from './post-process';
import type { BatchFormat, Settings } from './settings';

export type Delivery = 'download' | 'copy' | 'obsidian';

export interface DeliverySpec {
  delivery: Delivery;
  format: BatchFormat;
}

export interface DeliveryHost {
  // Resolve [poster path, MP4 URL] pairs for local video saving.
  resolveVideoUrls: Mp4Resolver;
  // Write text to the clipboard. Returns whether the write succeeded.
  copy: (text: string) => Promise<boolean>;
  // Start a file download. Resolves to an error message on failure, or null on success.
  download: (request: DownloadRequest) => Promise<string | null>;
  // Hand an obsidian://new?...&clipboard URL off to the OS handler.
  openObsidian: (url: string) => void;
}

export type DeliveryFailure =
  | {
      ok: false;
      delivery: Delivery;
      format: BatchFormat;
      reason: 'copy-failed' | 'obsidian-copy-failed';
    }
  | {
      ok: false;
      delivery: Delivery;
      format: BatchFormat;
      reason: 'download-failed';
      error: string;
    };

export type DeliverySuccess = {
  ok: true;
  delivery: Delivery;
  format: BatchFormat;
  ext: string;
  type: ExtractedContent['type'];
  videoUnresolved: boolean;
};

export type DeliveryResult = DeliverySuccess | DeliveryFailure;

export const VIDEO_UNRESOLVED_NOTICE: readonly [key: string, fallback: string] = [
  'video_unresolved',
  'Video kept as a link — reload the post once, then export again.',
];

// Map a failed DeliveryResult to its localized user-facing message without
// coupling this module to chrome.i18n.
export function formatDeliveryFailure(
  result: DeliveryFailure,
  localize: (key: string, fallback: string) => string
): string {
  switch (result.reason) {
    case 'obsidian-copy-failed':
      return localize(
        'obsidian_copy_failed',
        'Couldn’t copy the note to the clipboard, so Obsidian wasn’t opened. Try again.'
      );
    case 'copy-failed':
      return localize('copy_failed', 'Couldn’t copy to the clipboard. Try again.');
    case 'download-failed':
      return result.error || localize('download_failed', 'Download failed.');
  }
}

// Review-prompt qualification (preserves pre-refactor behavior for #218):
// Markdown Copy skips recordExport(), while Download, Add to Obsidian, and
// alternate-format Copy count.
export function shouldRecordDelivery(result: DeliverySuccess): boolean {
  return result.delivery !== 'copy' || result.format !== 'md';
}

export async function deliver(
  data: ExtractedContent,
  spec: DeliverySpec,
  settings: Settings,
  host: DeliveryHost
): Promise<DeliveryResult> {
  if (spec.delivery === 'obsidian' || spec.format === 'md') {
    return deliverMarkdown(data, spec.delivery, settings, host);
  }
  return deliverAlternateFormat(data, spec.delivery, spec.format, settings, host);
}

async function deliverMarkdown(
  data: ExtractedContent,
  delivery: Delivery,
  settings: Settings,
  host: DeliveryHost
): Promise<DeliveryResult> {
  const mdOptions = markdownOptions(settings, delivery);
  let video: LocalVideoResult = { status: 'none' };
  if (mdOptions.downloadImages && settings.saveVideos && data.body) {
    video = await resolveLocalVideo(data.body, data.tweetId, host.resolveVideoUrls);
  }

  const videoUnresolved = video.status === 'unresolved';
  const renderData =
    video.status === 'resolved' && data.body
      ? { ...data, markdown: renderMarkdown(data.body, { includeVideoLinks: true }) }
      : data;

  const processed = postProcess(renderData, {
    ...mdOptions,
    videoAttachments: video.status === 'resolved' ? video.attachments : undefined,
  });

  if (delivery === 'copy') {
    if (!(await host.copy(processed.markdown))) {
      return { ok: false, delivery, format: 'md', reason: 'copy-failed' };
    }
    return {
      ok: true,
      delivery,
      format: 'md',
      ext: 'md',
      type: processed.type,
      videoUnresolved: false,
    };
  }

  if (delivery === 'obsidian') {
    // Obsidian reads the note from the clipboard (#181). Never open it if the
    // copy failed — it would create a note from whatever the clipboard held before.
    if (!(await host.copy(processed.markdown))) {
      return {
        ok: false,
        delivery,
        format: 'md',
        reason: 'obsidian-copy-failed',
      };
    }
    const url = buildObsidianUrl(
      processed.filename,
      settings.obsidianVault.trim(),
      settings.obsidianFolder.trim()
    );
    host.openObsidian(url);
    return {
      ok: true,
      delivery,
      format: 'md',
      ext: 'md',
      type: processed.type,
      videoUnresolved: false,
    };
  }

  // Zip only earns its keep when there is media to keep together with the
  // Markdown — a lone .md in an archive is just an extra step for the user.
  const request: DownloadRequest = {
    action: 'DOWNLOAD_MD',
    content: processed.markdown,
    filename: processed.filename,
    images: processed.images.length > 0 ? processed.images : undefined,
    zip: settings.batchZip && processed.images.length > 0,
  };
  const error = await host.download(request);
  if (error !== null) {
    return {
      ok: false,
      delivery,
      format: 'md',
      reason: 'download-failed',
      error,
    };
  }

  return {
    ok: true,
    delivery,
    format: 'md',
    ext: 'md',
    type: processed.type,
    videoUnresolved,
  };
}

async function deliverAlternateFormat(
  data: ExtractedContent,
  delivery: 'download' | 'copy',
  format: ExportFormat,
  settings: Settings,
  host: DeliveryHost
): Promise<DeliveryResult> {
  const obsidianFriendly = settings.obsidianFriendly;
  const exported = buildFormatExport(format, data, {
    includeEngagement: settings.inlineStats,
    obsidianFriendly,
    frontmatterFields: obsidianFriendly
      ? settings.frontmatterFieldsObsidian
      : settings.frontmatterFields,
    obsidianTagsTemplate: settings.obsidianTagsTemplate.trim(),
    includeMetadata: settings.includeMetadata,
  });
  const filename = buildFilename(data, settings.filenameTemplate.trim()).replace(
    /\.md$/i,
    `.${exported.ext}`
  );

  if (delivery === 'copy') {
    if (!(await host.copy(exported.content))) {
      return { ok: false, delivery, format, reason: 'copy-failed' };
    }
    return {
      ok: true,
      delivery,
      format,
      ext: exported.ext,
      type: data.type,
      videoUnresolved: false,
    };
  }

  const request: DownloadRequest = {
    action: 'DOWNLOAD_MD',
    content: exported.content,
    filename,
    mime: exported.mime,
  };
  const error = await host.download(request);
  if (error !== null) {
    return {
      ok: false,
      delivery,
      format,
      reason: 'download-failed',
      error,
    };
  }

  return {
    ok: true,
    delivery,
    format,
    ext: exported.ext,
    type: data.type,
    videoUnresolved: false,
  };
}
