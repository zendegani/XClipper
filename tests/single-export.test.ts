import { describe, expect, it } from 'vitest';
import type { Document, MediaItem, TweetNode } from '../src/ast/types';
import type { ExportFormat } from '../src/shared/export-formats';
import { docToExtracted } from '../src/shared/extracted-content';
import { DEFAULT_SETTINGS, type BatchFormat, type Settings } from '../src/shared/settings';
import {
  deliver,
  formatDeliveryFailure,
  type Delivery,
  type DeliveryHost,
} from '../src/shared/single-export';
import type { DownloadRequest, ExtractedContent } from '../src/types/messages';

const PHOTO = 'https://pbs.twimg.com/media/photo.jpg';
const POSTER = 'https://pbs.twimg.com/amplify_video_thumb/333/img/Poster.jpg';
const POSTER_PATH = '/amplify_video_thumb/333/img/poster.jpg';
const MP4 = 'https://video.twimg.com/amplify_video/333/vid/avc1/1280x720/Clip.mp4';

type MediaKind = 'none' | 'photo' | 'video';

function makeExtracted(mediaKind: MediaKind = 'video'): ExtractedContent {
  const media: MediaItem[] =
    mediaKind === 'none'
      ? []
      : mediaKind === 'photo'
        ? [{ kind: 'image', url: PHOTO }]
        : [
            { kind: 'image', url: PHOTO },
            { kind: 'video', url: POSTER, posterUrl: POSTER },
          ];
  const doc: Document = {
    version: 1,
    metadata: {
      type: 'tweet',
      sourceUrl: 'https://x.com/alice/status/222',
      tweetId: '222',
      author: { name: 'Alice', handle: 'alice' },
      date: '2026-05-01T00:01:00.000Z',
      engagement: { likes: 12, reposts: 3 },
    },
    body: {
      type: 'tweet',
      author: { name: 'Alice', handle: 'alice' },
      date: '2026-05-01T00:01:00.000Z',
      tweetId: '222',
      text: [{ type: 'text', value: 'Hello world' }],
      media,
    },
  };
  return docToExtracted(doc);
}

interface MemoryHost extends DeliveryHost {
  events: string[];
  videoRequests: string[];
  clipboard: string[];
  downloads: DownloadRequest[];
  obsidianUrls: string[];
}

function createMemoryHost(
  opts: {
    videoUrls?: [string, string][];
    copySucceeds?: boolean;
    downloadError?: string | null;
  } = {}
): MemoryHost {
  const events: string[] = [];
  const videoRequests: string[] = [];
  const clipboard: string[] = [];
  const downloads: DownloadRequest[] = [];
  const obsidianUrls: string[] = [];
  return {
    events,
    videoRequests,
    clipboard,
    downloads,
    obsidianUrls,
    async resolveVideoUrls(tweetId) {
      events.push(`video:${tweetId}`);
      videoRequests.push(tweetId);
      return opts.videoUrls ?? [];
    },
    async copy(text) {
      events.push('copy');
      clipboard.push(text);
      return opts.copySucceeds ?? true;
    },
    async download(request) {
      events.push('download');
      downloads.push(request);
      return opts.downloadError ?? null;
    },
    openObsidian(url) {
      events.push('obsidian');
      obsidianUrls.push(url);
    },
  };
}

const FORMATS: BatchFormat[] = ['md', 'txt', 'html', 'json', 'csv'];
const DELIVERIES: Delivery[] = ['download', 'copy', 'obsidian'];

interface VideoCase {
  name: string;
  mediaKind: MediaKind;
  settings: Partial<Settings>;
  videoUrls: [string, string][];
  expectVideoLookup: boolean;
  expectMp4: boolean;
  expectUnresolved: boolean;
}

const VIDEO_STATES: VideoCase[] = [
  {
    name: 'save-off',
    mediaKind: 'video',
    settings: { downloadImages: false, saveVideos: false },
    videoUrls: [[POSTER_PATH, MP4]],
    expectVideoLookup: false,
    expectMp4: false,
    expectUnresolved: false,
  },
  {
    name: 'save-images',
    mediaKind: 'video',
    settings: { downloadImages: true, saveVideos: false },
    videoUrls: [[POSTER_PATH, MP4]],
    expectVideoLookup: false,
    expectMp4: false,
    expectUnresolved: false,
  },
  {
    name: 'media-no-video',
    mediaKind: 'photo',
    settings: { downloadImages: true, saveVideos: true },
    videoUrls: [[POSTER_PATH, MP4]],
    expectVideoLookup: false,
    expectMp4: false,
    expectUnresolved: false,
  },
  {
    name: 'media-resolved',
    mediaKind: 'video',
    settings: { downloadImages: true, saveVideos: true },
    videoUrls: [[POSTER_PATH, MP4]],
    expectVideoLookup: true,
    expectMp4: true,
    expectUnresolved: false,
  },
  {
    name: 'media-unresolved',
    mediaKind: 'video',
    settings: { downloadImages: true, saveVideos: true },
    videoUrls: [],
    expectVideoLookup: true,
    expectMp4: false,
    expectUnresolved: true,
  },
];

const MIME_BY_FORMAT: Record<ExportFormat, string> = {
  txt: 'text/plain',
  html: 'text/html',
  json: 'application/json',
  csv: 'text/csv',
};

const matrix = FORMATS.flatMap((format) =>
  DELIVERIES.flatMap((delivery) =>
    VIDEO_STATES.map((video) => ({ format, delivery, video }))
  )
);

describe('deliver() — format × Delivery × local-video matrix', () => {
  it.each(matrix)('$format / $delivery / $video.name', async ({ format, delivery, video }) => {
    const data = makeExtracted(video.mediaKind);
    const originalMarkdown = data.markdown;
    const settings: Settings = { ...DEFAULT_SETTINGS, ...video.settings };
    const host = createMemoryHost({ videoUrls: video.videoUrls });

    const result = await deliver(data, { delivery, format }, settings, host);

    const effectiveFormat: BatchFormat = delivery === 'obsidian' ? 'md' : format;
    const isMdDownload = delivery === 'download' && effectiveFormat === 'md';

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.delivery).toBe(delivery);
    expect(result.format).toBe(effectiveFormat);
    expect(result.ext).toBe(effectiveFormat);
    expect(result.type).toBe('tweet');
    expect(result.videoUnresolved).toBe(isMdDownload && video.expectUnresolved);
    // Input wrapper is not mutated when re-rendering with local video links.
    expect(data.markdown).toBe(originalMarkdown);

    // Local-video lookup happens ONLY for Markdown downloads in Media mode on video posts.
    expect(host.videoRequests).toEqual(isMdDownload && video.expectVideoLookup ? ['222'] : []);

    if (delivery === 'download') {
      expect(host.downloads).toHaveLength(1);
      expect(host.clipboard).toHaveLength(0);
      expect(host.obsidianUrls).toHaveLength(0);

      const req = host.downloads[0];
      expect(req.action).toBe('DOWNLOAD_MD');
      expect(req.filename).toBe(`alice-222.${effectiveFormat}`);

      if (effectiveFormat === 'md') {
        expect(req.mime).toBeUndefined();
        if (settings.downloadImages) {
          expect(req.images?.some((i) => i.url === PHOTO)).toBe(true);
          if (video.expectMp4) {
            expect(req.images).toContainEqual({
              url: MP4,
              filename: 'alice-222/Clip.mp4',
            });
            expect(req.content).toContain('[▶ Video](alice-222/Clip.mp4)');
          } else {
            expect(req.images?.some((i) => i.url === MP4)).toBeFalsy();
            expect(req.content).not.toContain('Clip.mp4');
          }
        } else {
          expect(req.images).toBeUndefined();
          expect(req.content).toContain(PHOTO);
        }
      } else {
        expect(req.mime).toBe(MIME_BY_FORMAT[effectiveFormat]);
        expect(req.images).toBeUndefined();
        expect(req.zip).toBeUndefined();
      }
    } else if (delivery === 'copy') {
      expect(host.clipboard).toHaveLength(1);
      expect(host.downloads).toHaveLength(0);
      expect(host.obsidianUrls).toHaveLength(0);
      expect(host.clipboard[0]).toContain('Hello world');
      // Copy never rewrites images to local paths even when downloadImages is on.
      if (effectiveFormat === 'md') {
        expect(host.clipboard[0]).toContain(PHOTO);
      }
    } else {
      // Obsidian always delivers Markdown via clipboard first, then opens URI.
      expect(host.events).toEqual(['copy', 'obsidian']);
      expect(host.clipboard).toHaveLength(1);
      expect(host.clipboard[0]).toContain('author: "[[@alice]]"');
      expect(host.clipboard[0]).toContain(PHOTO);
      expect(host.obsidianUrls).toEqual(['obsidian://new?file=alice-222&clipboard']);
      expect(host.downloads).toHaveLength(0);
    }
  });
});

describe('deliver() — zip-only-with-media rule', () => {
  it('zips a Markdown download when batchZip is on and media files are present', async () => {
    const host = createMemoryHost();
    const settings: Settings = { ...DEFAULT_SETTINGS, downloadImages: true, batchZip: true };

    const result = await deliver(makeExtracted('photo'), { delivery: 'download', format: 'md' }, settings, host);

    expect(result.ok).toBe(true);
    expect(host.downloads[0].zip).toBe(true);
    expect(host.downloads[0].images).toEqual([{ url: PHOTO, filename: 'alice-222/photo.jpg' }]);
  });

  it('does not zip a Markdown download when the post has no media', async () => {
    const host = createMemoryHost();
    const settings: Settings = { ...DEFAULT_SETTINGS, downloadImages: true, batchZip: true };

    const result = await deliver(makeExtracted('none'), { delivery: 'download', format: 'md' }, settings, host);

    expect(result.ok).toBe(true);
    expect(host.downloads[0].zip).toBe(false);
    expect(host.downloads[0].images).toBeUndefined();
  });

  it('does not zip a Markdown download when local media saving is off', async () => {
    const host = createMemoryHost();
    const settings: Settings = { ...DEFAULT_SETTINGS, downloadImages: false, batchZip: true };

    const result = await deliver(makeExtracted('photo'), { delivery: 'download', format: 'md' }, settings, host);

    expect(result.ok).toBe(true);
    expect(host.downloads[0].zip).toBe(false);
    expect(host.downloads[0].images).toBeUndefined();
  });

  it('does not zip a Markdown download when batchZip is off', async () => {
    const host = createMemoryHost();
    const settings: Settings = { ...DEFAULT_SETTINGS, downloadImages: true, batchZip: false };

    const result = await deliver(makeExtracted('photo'), { delivery: 'download', format: 'md' }, settings, host);

    expect(result.ok).toBe(true);
    expect(host.downloads[0].zip).toBe(false);
    expect(host.downloads[0].images).toHaveLength(1);
  });
});

describe('deliver() — filename templates, Obsidian options, and failure reasons', () => {
  it('applies filenameTemplate and swaps the extension for alternate formats', async () => {
    const host = createMemoryHost();
    const settings: Settings = { ...DEFAULT_SETTINGS, filenameTemplate: '  note-{handle}-{id}  ' };

    const result = await deliver(makeExtracted('photo'), { delivery: 'download', format: 'json' }, settings, host);

    expect(result).toEqual({
      ok: true,
      delivery: 'download',
      format: 'json',
      ext: 'json',
      type: 'tweet',
      videoUnresolved: false,
    });
    expect(host.downloads[0].filename).toBe('note-alice-222.json');
    expect(host.downloads[0].mime).toBe('application/json');
  });

  it('trims Obsidian vault and folder when building the obsidian:// URI', async () => {
    const host = createMemoryHost();
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      obsidianVault: '  My Vault  ',
      obsidianFolder: '  Inbox/Tweets  ',
      filenameTemplate: '{handle}-{id}',
    };

    const result = await deliver(makeExtracted('none'), { delivery: 'obsidian', format: 'md' }, settings, host);

    expect(result.ok).toBe(true);
    expect(host.obsidianUrls).toEqual([
      'obsidian://new?vault=My%20Vault&file=Inbox%2FTweets%2Falice-222&clipboard',
    ]);
  });

  it('does not open Obsidian when the clipboard write fails', async () => {
    const host = createMemoryHost({ copySucceeds: false });

    const result = await deliver(makeExtracted('none'), { delivery: 'obsidian', format: 'md' }, DEFAULT_SETTINGS, host);

    expect(result).toEqual({
      ok: false,
      delivery: 'obsidian',
      format: 'md',
      reason: 'obsidian-copy-failed',
    });
    expect(host.obsidianUrls).toEqual([]);
  });

  it.each<BatchFormat>(FORMATS)('reports copy-failed for %s copy when clipboard rejects', async (format) => {
    const host = createMemoryHost({ copySucceeds: false });

    const result = await deliver(makeExtracted('none'), { delivery: 'copy', format }, DEFAULT_SETTINGS, host);

    expect(result).toEqual({
      ok: false,
      delivery: 'copy',
      format,
      reason: 'copy-failed',
    });
  });

  it.each<BatchFormat>(FORMATS)('reports download-failed with the error message for %s download', async (format) => {
    const host = createMemoryHost({ downloadError: 'Disk full' });

    const result = await deliver(makeExtracted('none'), { delivery: 'download', format }, DEFAULT_SETTINGS, host);

    expect(result).toEqual({
      ok: false,
      delivery: 'download',
      format,
      reason: 'download-failed',
      error: 'Disk full',
    });
  });

  it('formats failure results via the caller localize function', () => {
    const localize = (key: string) => key;
    expect(
      formatDeliveryFailure({ ok: false, delivery: 'obsidian', format: 'md', reason: 'obsidian-copy-failed' }, localize)
    ).toBe('obsidian_copy_failed');
    expect(
      formatDeliveryFailure({ ok: false, delivery: 'copy', format: 'md', reason: 'copy-failed' }, localize)
    ).toBe('copy_failed');
    expect(
      formatDeliveryFailure({ ok: false, delivery: 'download', format: 'md', reason: 'download-failed', error: 'Disk full' }, localize)
    ).toBe('Disk full');
    expect(
      formatDeliveryFailure({ ok: false, delivery: 'download', format: 'md', reason: 'download-failed', error: '' }, localize)
    ).toBe('download_failed');
  });
});

describe('deliver() — reply-context videos (#224)', () => {
  const ctxPost = (tweetId: string, media: MediaItem[] = []): TweetNode => ({
    type: 'tweet',
    author: { name: `User ${tweetId}`, handle: `u${tweetId}` },
    date: '2026-05-01T00:00:00.000Z',
    tweetId,
    text: [{ type: 'text', value: `context ${tweetId}` }],
    media,
  });

  const makeReplyExtracted = (context: TweetNode[]): ExtractedContent =>
    docToExtracted({
      version: 1,
      metadata: {
        type: 'tweet',
        sourceUrl: 'https://x.com/alice/status/222',
        tweetId: '222',
        author: { name: 'Alice', handle: 'alice' },
        date: '2026-05-01T00:01:00.000Z',
      },
      context,
      body: {
        type: 'tweet',
        author: { name: 'Alice', handle: 'alice' },
        date: '2026-05-01T00:01:00.000Z',
        tweetId: '222',
        text: [{ type: 'text', value: 'My reply' }],
        media: [],
      },
    });

  it('resolves, localizes, and queues a video in a visible reply-context post', async () => {
    const data = makeReplyExtracted([
      ctxPost('101', [{ kind: 'video', url: POSTER, posterUrl: POSTER }]),
    ]);
    const host = createMemoryHost({ videoUrls: [[POSTER_PATH, MP4]] });
    const settings: Settings = { ...DEFAULT_SETTINGS, downloadImages: true, saveVideos: true };

    const result = await deliver(data, { delivery: 'download', format: 'md' }, settings, host);

    expect(result).toEqual({
      ok: true,
      delivery: 'download',
      format: 'md',
      ext: 'md',
      type: 'tweet',
      videoUnresolved: false,
    });
    expect(host.videoRequests).toEqual(['222']);
    expect(host.downloads[0].content).toContain('> ![🎥 Video](alice-222/Poster.jpg)');
    expect(host.downloads[0].content).toContain('> [▶ Video](alice-222/Clip.mp4)');
    expect(host.downloads[0].images).toEqual([
      { url: POSTER, filename: 'alice-222/Poster.jpg' },
      { url: MP4, filename: 'alice-222/Clip.mp4' },
    ]);
  });

  it('skips video resolution and avoids false unresolved notices for folded-only context videos', async () => {
    const data = makeReplyExtracted([
      ctxPost('101'),
      ctxPost('102', [{ kind: 'video', url: POSTER, posterUrl: POSTER }]),
      ctxPost('103'),
      ctxPost('104'),
      ctxPost('105'),
    ]);
    const host = createMemoryHost({ videoUrls: [] });
    const settings: Settings = { ...DEFAULT_SETTINGS, downloadImages: true, saveVideos: true };

    const result = await deliver(data, { delivery: 'download', format: 'md' }, settings, host);

    expect(result).toEqual({
      ok: true,
      delivery: 'download',
      format: 'md',
      ext: 'md',
      type: 'tweet',
      videoUnresolved: false,
    });
    expect(host.videoRequests).toEqual([]);
    expect(host.downloads[0].images).toBeUndefined();
    expect(host.downloads[0].content).not.toContain('Clip.mp4');
  });
});
