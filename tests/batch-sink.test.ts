import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  INCOMPLETE_SUBFOLDER,
  batchFolderName,
  itemFiles,
  openRun,
  planBatch,
  renderItem,
  uniqueFilename,
  type StoredItem,
} from '../src/background/batch-sink';
import type { Document } from '../src/ast/types';
import { markdownOptions } from '../src/shared/post-process';
import { REVIEW_KEY } from '../src/shared/review-prompt';
import { DEFAULT_SETTINGS, type BatchFormat, type BatchOutput } from '../src/shared/settings';

// One set of batch output rules for every engine (#138). Scroll, Auto Full and
// Auto Fast all plan a run through planBatch, so these cases hold for each of them.

const FORMATS: BatchFormat[] = ['md', 'txt', 'html', 'json', 'csv'];
const OUTPUTS: BatchOutput[] = ['separate', 'both', 'combined'];
// The popup's save-locally control: Off | Images | Media.
const SAVE_LOCALLY = [
  { name: 'off', downloadImages: false, saveVideos: false },
  { name: 'images', downloadImages: true, saveVideos: false },
  { name: 'media', downloadImages: true, saveVideos: true },
];
const combinations = FORMATS.flatMap((format) =>
  OUTPUTS.flatMap((output) =>
    [false, true].flatMap((batchZip) => SAVE_LOCALLY.map((local) => ({ format, output, batchZip, ...local })))
  )
);

describe('planBatch', () => {
  it.each(combinations)('$format / $output / zip $batchZip / save $name', (c) => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, ...c }, c.format, c.output);
    const output = c.format === 'csv' ? 'combined' : c.output;
    const perItemFiles = output !== 'combined';

    // CSV has no per-item form: one combined file.
    expect(plan.output).toBe(output);
    // Local images can't go into the archive, so they turn zip off for Markdown.
    expect(plan.zip).toBe(c.batchZip && perItemFiles && !(c.format === 'md' && c.downloadImages));
    // Videos ride a post's own Markdown file (#136: Both has one too).
    expect(plan.localVideo).toBe(c.format === 'md' && perItemFiles && c.saveVideos && c.downloadImages);
    expect(plan.zip && plan.localVideo).toBe(false);
  });

  it('renders Markdown with the same options as a single download', () => {
    const settings = { ...DEFAULT_SETTINGS, obsidianFriendly: true, obsidianTagsTemplate: 'reading' };
    expect(planBatch(settings, 'md', 'separate').markdown).toEqual(markdownOptions(settings, 'download'));
  });

  it('survives storage: a Scroll job keeps its plan across a worker restart', () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, inlineStats: true }, 'html', 'both');
    expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
  });
});

const POSTER = 'https://pbs.twimg.com/amplify_video_thumb/1/img/poster.jpg';
const MP4 = 'https://video.twimg.com/amplify_video/1/vid/avc1/1280x720/clip.mp4';
const PHOTO = 'https://pbs.twimg.com/media/photo.jpg';

// A post with a photo and a video whose MP4 is already known (the shape GraphQL
// Batch maps, and Scroll's once the orchestrator has resolved its videos).
const videoDoc: Document = {
  version: 1,
  metadata: {
    type: 'tweet',
    sourceUrl: 'https://x.com/jane/status/1',
    tweetId: '1',
    author: { name: 'Jane', handle: 'jane' },
    date: '2026-01-02T10:00:00.000Z',
  },
  body: {
    type: 'tweet',
    author: { name: 'Jane', handle: 'jane' },
    date: '2026-01-02T10:00:00.000Z',
    tweetId: '1',
    text: [{ type: 'text', value: 'Look' }],
    media: [
      { kind: 'image', url: PHOTO },
      { kind: 'video', url: MP4, posterUrl: POSTER },
    ],
  },
};

const MEDIA = { ...DEFAULT_SETTINGS, downloadImages: true, saveVideos: true };

function filesFor(settings: typeof DEFAULT_SETTINGS, format: BatchFormat, output: BatchOutput) {
  const plan = planBatch(settings, format, output);
  const rendered = renderItem(videoDoc, plan);
  return { rendered, files: itemFiles(videoDoc, rendered, 'post.md', plan) };
}

describe('itemFiles', () => {
  it('saves the Markdown with its images and videos, linked locally', () => {
    const { rendered, files } = filesFor(MEDIA, 'md', 'both');
    const md = files.find((f) => f.path === 'post.md');
    const remote = files.filter((f) => 'url' in f).map((f) => ('url' in f ? f.url : ''));

    expect(remote.sort()).toEqual([PHOTO, POSTER, MP4].sort());
    expect(md && 'content' in md && md.content).toBe(rendered.markdown);
    expect(rendered.markdown).not.toContain(`(${MP4})`);
    expect(rendered.markdown).toMatch(/\[▶ Video\]\([^)]*clip\.mp4\)/);
  });

  it('leaves media on X when nothing is saved locally', () => {
    const { rendered, files } = filesFor(DEFAULT_SETTINGS, 'md', 'separate');
    expect(files.map((f) => f.path)).toEqual(['post.md']);
    expect(rendered.markdown).toContain(PHOTO);
  });

  it('writes one file in the chosen format, and no media, for other formats', () => {
    const { files } = filesFor(MEDIA, 'html', 'separate');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: 'post.html', mime: 'text/html' });
  });

  it('puts no remote file in a zip run', () => {
    const { files } = filesFor({ ...DEFAULT_SETTINGS, batchZip: true }, 'md', 'separate');
    expect(files.every((f) => 'content' in f)).toBe(true);
  });

  it('saves visible reply-context videos and omits folded middle context videos (#224)', () => {
    const headPoster = 'https://pbs.twimg.com/amplify_video_thumb/10/img/head.jpg';
    const headMp4 = 'https://video.twimg.com/amplify_video/10/vid/720/head.mp4';
    const hiddenPoster = 'https://pbs.twimg.com/amplify_video_thumb/20/img/hidden.jpg';
    const hiddenMp4 = 'https://video.twimg.com/amplify_video/20/vid/720/hidden.mp4';
    const tailPoster = 'https://pbs.twimg.com/amplify_video_thumb/50/img/tail.jpg';
    const tailMp4 = 'https://video.twimg.com/amplify_video/50/vid/720/tail.mp4';
    const ctx = (id: string, media: { kind: 'video'; url: string; posterUrl: string }[] = []) => ({
      type: 'tweet' as const,
      author: { name: `U${id}`, handle: `u${id}` },
      date: '2026-01-02T10:00:00.000Z',
      tweetId: id,
      text: [{ type: 'text' as const, value: `post ${id}` }],
      media,
    });
    const replyWithContextVideos: Document = {
      version: 1,
      metadata: {
        type: 'tweet',
        sourceUrl: 'https://x.com/jane/status/99',
        tweetId: '99',
        author: { name: 'Jane', handle: 'jane' },
        date: '2026-01-02T10:00:00.000Z',
      },
      context: [
        ctx('1', [{ kind: 'video', url: headMp4, posterUrl: headPoster }]),
        ctx('2', [{ kind: 'video', url: hiddenMp4, posterUrl: hiddenPoster }]),
        ctx('3'),
        ctx('4'),
        ctx('5', [{ kind: 'video', url: tailMp4, posterUrl: tailPoster }]),
      ],
      body: {
        type: 'tweet',
        author: { name: 'Jane', handle: 'jane' },
        date: '2026-01-02T10:00:00.000Z',
        tweetId: '99',
        text: [{ type: 'text', value: 'My reply' }],
        media: [],
      },
    };

    const plan = planBatch(MEDIA, 'md', 'separate');
    const rendered = renderItem(replyWithContextVideos, plan);
    const files = itemFiles(replyWithContextVideos, rendered, 'jane-99.md', plan);
    const remote = files.filter((f) => 'url' in f).map((f) => ('url' in f ? f.url : ''));

    expect(remote.sort()).toEqual([headPoster, headMp4, tailPoster, tailMp4].sort());
    expect(rendered.markdown).toContain('> [▶ Video](jane-99/head.mp4)');
    expect(rendered.markdown).toContain('> [▶ Video](jane-99/tail.mp4)');
    expect(rendered.markdown).not.toContain('hidden.mp4');
    expect(rendered.markdown).not.toContain('hidden.jpg');
  });
});

describe('batchFolderName', () => {
  const NOW = new Date(2026, 5, 11, 14, 30, 52);

  it('derives the folder name from the start time', () => {
    expect(batchFolderName(NOW)).toBe('xclipper-batch-20260611-143052');
  });

  it('prepends the trimmed download folder when set', () => {
    expect(batchFolderName(NOW, '  XClipper/Saved  ')).toBe('XClipper/Saved/xclipper-batch-20260611-143052');
  });
});

describe('uniqueFilename', () => {
  it('returns the name unchanged when unused', () => {
    expect(uniqueFilename([], 'foo.md')).toBe('foo.md');
  });

  it('suffixes -2, -3… case-insensitively before the extension on collision', () => {
    expect(uniqueFilename(['foo.md'], 'Foo.md')).toBe('Foo-2.md');
    expect(uniqueFilename(['foo.md', 'foo-2.md'], 'foo.md')).toBe('foo-3.md');
  });

  it('handles names without an extension', () => {
    expect(uniqueFilename(['foo'], 'foo')).toBe('foo-2');
  });
});

function simpleDoc(id: string, text: string, handle = 'jane'): Document {
  const author = { name: handle, handle };
  const date = '2026-01-02T10:00:00.000Z';
  return {
    version: 1,
    metadata: { type: 'tweet', sourceUrl: `https://x.com/${handle}/status/${id}`, tweetId: id, author, date },
    body: { type: 'tweet', author, date, tweetId: id, text: [{ type: 'text', value: text }], media: [] },
  };
}

describe('openRun', () => {
  type ChangeListener = (delta: { id: number; state: { current: string } }) => void;
  let downloads: { filename: string; url: string }[];
  let localStore: Record<string, unknown>;
  let changeListeners: Set<ChangeListener>;
  let origDownloads: unknown;
  let origStorageLocal: unknown;
  const origCreateObjectURL = URL.createObjectURL;

  beforeEach(() => {
    downloads = [];
    localStore = {};
    changeListeners = new Set();
    const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
    origDownloads = chromeGlobal.downloads;
    origStorageLocal = (chromeGlobal.storage as Record<string, unknown>).local;
    // @ts-expect-error -- absent in a Chrome MV3 service worker
    URL.createObjectURL = undefined;
    chromeGlobal.downloads = {
      download: (opts: { filename: string; url: string }, cb: (id: number) => void) => {
        downloads.push(opts);
        const id = downloads.length;
        cb(id);
        queueMicrotask(() => changeListeners.forEach((l) => l({ id, state: { current: 'complete' } })));
      },
      onChanged: {
        addListener: (fn: ChangeListener) => changeListeners.add(fn),
        removeListener: (fn: ChangeListener) => changeListeners.delete(fn),
      },
    };
    (chromeGlobal.storage as Record<string, unknown>).local = {
      get: (keys: string | string[], cb?: (r: Record<string, unknown>) => void) => {
        const out: Record<string, unknown> = {};
        for (const k of Array.isArray(keys) ? keys : [keys]) if (k in localStore) out[k] = localStore[k];
        cb?.(out);
        return Promise.resolve(out);
      },
      set: (items: Record<string, unknown>) => {
        Object.assign(localStore, items);
        return Promise.resolve();
      },
    };
  });

  afterEach(() => {
    URL.createObjectURL = origCreateObjectURL;
    const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
    chromeGlobal.downloads = origDownloads;
    (chromeGlobal.storage as Record<string, unknown>).local = origStorageLocal;
  });

  const decodeDataUrl = (url: string): string => decodeURIComponent(url.slice(url.indexOf(',') + 1));
  const decodeZipBytes = (url: string): Uint8Array => {
    const bin = atob(url.slice(url.indexOf(',') + 1));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  };
  const decodeZipText = (url: string): string => new TextDecoder().decode(decodeZipBytes(url));

  it('dedupes colliding filenames synchronously across concurrent writes and finalizes data.json + recordExport', async () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{handle}' }, 'md', 'separate');
    const run = openRun(plan, 'run-folder');

    const [a, b] = await Promise.all([
      run.write(simpleDoc('1', 'first')),
      run.write(simpleDoc('2', 'second')),
    ]);
    expect(a.filename).toBe('jane.md');
    expect(b.filename).toBe('jane-2.md');

    const summary = await run.finalize({ jobId: 'job-1', status: 'done', failures: [] });
    expect(summary).toEqual({ exported: 2, incomplete: 0, folder: 'run-folder' });

    const paths = downloads.map((d) => d.filename);
    expect(paths).toContain('run-folder/jane.md');
    expect(paths).toContain('run-folder/jane-2.md');
    expect(paths).toContain('run-folder/data.json');
    expect(paths.some((p) => p.includes('x-compilation-'))).toBe(false);

    const manifest = JSON.parse(decodeDataUrl(downloads.find((d) => d.filename === 'run-folder/data.json')!.url));
    expect(manifest.jobId).toBe('job-1');
    expect(manifest.completed).toBe(2);
    expect(manifest.items.map((i: StoredItem) => i.filename)).toEqual(['jane.md', 'jane-2.md']);

    await Promise.resolve();
    expect((localStore[REVIEW_KEY] as { count: number } | undefined)?.count).toBe(1);
  });

  it('writes only data.json and Compilation in combined mode', async () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{id}' }, 'md', 'combined');
    const run = openRun(plan, 'run-combined');

    await run.write(simpleDoc('1', 'first'));
    await run.write(simpleDoc('2', 'second'));
    expect(downloads).toHaveLength(0);

    await run.finalize({ jobId: 'job-c', status: 'done', failures: [] });
    const paths = downloads.map((d) => d.filename);
    expect(paths).toContain('run-combined/data.json');
    expect(paths.some((p) => p.startsWith('run-combined/x-compilation-') && p.endsWith('.md'))).toBe(true);
    expect(paths.some((p) => p.endsWith('/1.md'))).toBe(false);
  });

  it('quarantines incomplete items into the stub subfolder without adding them to data.json, Compilation, or review count', async () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{handle}' }, 'md', 'both');
    const run = openRun(plan, 'run-q');

    await run.quarantine(simpleDoc('1', 'stub one'));
    await run.quarantine(simpleDoc('2', 'stub two'));
    const summary = await run.finalize({ jobId: 'job-q', status: 'done', failures: [] });

    expect(summary).toEqual({ exported: 0, incomplete: 2, folder: 'run-q' });
    expect(downloads.map((d) => d.filename)).toEqual([
      `run-q/${INCOMPLETE_SUBFOLDER}/jane.md`,
      `run-q/${INCOMPLETE_SUBFOLDER}/jane-2.md`,
    ]);
    await Promise.resolve();
    expect(localStore[REVIEW_KEY]).toBeUndefined();
  });

  it('buffers written and quarantined files into one zip archive in zip mode', async () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{id}', batchZip: true }, 'md', 'separate');
    const run = openRun(plan, 'run-zip');

    await run.write(simpleDoc('1', 'good post'));
    await run.quarantine(simpleDoc('2', 'stub post'));
    expect(downloads).toHaveLength(0);

    const summary = await run.finalize({ jobId: 'job-z', status: 'done', failures: [] });
    expect(summary).toEqual({ exported: 1, incomplete: 1, folder: 'run-zip' });

    const zipDownload = downloads.find((d) => d.filename.endsWith('.zip'));
    expect(zipDownload).toBeDefined();
    const zipText = decodeZipText(zipDownload!.url);
    expect(zipText).toContain('1.md');
    expect(zipText).toContain(`${INCOMPLETE_SUBFOLDER}/2.md`);

    const manifest = JSON.parse(decodeDataUrl(downloads.find((d) => d.filename === 'run-zip/data.json')!.url));
    expect(manifest.items.map((i: StoredItem) => i.filename)).toEqual(['1.md']);
  });

  it('reopens a run from storedItems preserving filename collisions, zip entries, Compilation, and data.json', async () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{handle}', batchZip: true }, 'md', 'both');
    const firstDoc = simpleDoc('1', 'saved before restart');
    const stored: StoredItem[] = [{ url: firstDoc.metadata.sourceUrl, filename: 'jane.md', doc: firstDoc }];

    const reopened = openRun(plan, 'run-reopen', stored);
    const second = await reopened.write(simpleDoc('2', 'saved after restart'));
    expect(second.filename).toBe('jane-2.md');

    const summary = await reopened.finalize({ jobId: 'job-r', status: 'done', failures: [] });
    expect(summary).toEqual({ exported: 2, incomplete: 0, folder: 'run-reopen' });

    const zipDownload = downloads.find((d) => d.filename.endsWith('.zip'));
    expect(zipDownload).toBeDefined();
    const zipText = decodeZipText(zipDownload!.url);
    expect(zipText).toContain('jane.md');
    expect(zipText).toContain('jane-2.md');

    const compilation = downloads.find((d) => d.filename.includes('x-compilation-'));
    expect(compilation).toBeDefined();
    const compilationText = decodeDataUrl(compilation!.url);
    expect(compilationText).toContain('saved before restart');
    expect(compilationText).toContain('saved after restart');

    const manifest = JSON.parse(decodeDataUrl(downloads.find((d) => d.filename === 'run-reopen/data.json')!.url));
    expect(manifest.items.map((i: StoredItem) => i.filename)).toEqual(['jane.md', 'jane-2.md']);
  });

  it('falls back to a single loose download without zip duplication when persist returns false in zip mode', async () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{id}', batchZip: true }, 'md', 'separate');
    const run = openRun(plan, 'run-quota');

    await run.write(simpleDoc('1', 'stored ok'), { persist: async () => true });
    await run.write(simpleDoc('2', 'quota exceeded'), { persist: async () => false });

    const summary = await run.finalize({ jobId: 'job-q2', status: 'done', completed: 2, failures: [] });
    expect(summary).toEqual({ exported: 1, incomplete: 0, folder: 'run-quota' });

    expect(downloads.map((d) => d.filename)).toContain('run-quota/2.md');
    expect(downloads.map((d) => d.filename)).not.toContain('run-quota/1.md');

    const zipDownload = downloads.find((d) => d.filename.endsWith('.zip'));
    expect(zipDownload).toBeDefined();
    const zipText = decodeZipText(zipDownload!.url);
    expect(zipText).toContain('1.md');
    expect(zipText).not.toContain('2.md');
  });

  it('leaves run state unchanged when rendering a broken doc throws', async () => {
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{handle}' }, 'md', 'separate');
    const run = openRun(plan, 'run-err');
    const broken = {
      ...simpleDoc('1', 'broken'),
      metadata: { ...simpleDoc('1', 'broken').metadata, author: undefined },
    } as unknown as Document;

    await expect(run.write(broken)).rejects.toThrow();
    const ok = await run.write(simpleDoc('2', 'good'));
    expect(ok.filename).toBe('jane.md');
    const summary = await run.finalize({ jobId: 'job-err', status: 'done', failures: [] });
    expect(summary.exported).toBe(1);
  });
});
