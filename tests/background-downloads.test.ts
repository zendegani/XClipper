import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_KEY } from '../src/shared/settings';
import { handleDownloadMd, startFileDownload } from '../src/background/downloads';

type ChangeListener = (delta: chrome.downloads.DownloadDelta) => void;
type DownloadCall = chrome.downloads.DownloadOptions;

interface ChromeMock {
  runtime: {
    lastError?: { message: string };
  };
  storage: {
    local: {
      get: (keys: unknown, cb: (r: Record<string, unknown>) => void) => void;
      set: (items: Record<string, unknown>) => void;
    };
  };
  downloads: {
    download: (options: DownloadCall, cb?: (id?: number) => void) => void;
    onChanged: {
      addListener: (fn: ChangeListener) => void;
      removeListener: (fn: ChangeListener) => void;
    };
  };
}

const chromeGlobal = (globalThis as unknown as { chrome: ChromeMock }).chrome;
const originalStorageGet = chromeGlobal.storage.local.get;
const originalDownloads = chromeGlobal.downloads;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalFetch = globalThis.fetch;

// Decode a STORED ZIP archive from a base64 data: URL so tests assert the real
// container produced by handleDownloadMd rather than internal helpers.
function readZipDataUrl(dataUrl: string): { name: string; bytes: Uint8Array; text: string }[] {
  const prefix = 'data:application/zip;base64,';
  expect(dataUrl.startsWith(prefix)).toBe(true);
  const raw = Buffer.from(dataUrl.slice(prefix.length), 'base64');
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries: { name: string; bytes: Uint8Array; text: string }[] = [];
  let pos = 0;
  while (pos + 4 <= bytes.length && view.getUint32(pos, true) === 0x04034b50) {
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = decoder.decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    const start = pos + 30 + nameLen + extraLen;
    const entryBytes = bytes.slice(start, start + size);
    entries.push({ name, bytes: entryBytes, text: decoder.decode(entryBytes) });
    pos = start + size;
  }
  return entries;
}

describe('background downloads', () => {
  let storedSettings: Record<string, unknown>;
  let downloads: DownloadCall[];
  let changeListeners: Set<ChangeListener>;
  let nextId: number;
  let onDownload: ((options: DownloadCall, cb?: (id?: number) => void) => void) | null;

  beforeEach(() => {
    storedSettings = {};
    downloads = [];
    changeListeners = new Set();
    nextId = 1;
    onDownload = null;
    chromeGlobal.runtime.lastError = undefined;
    chromeGlobal.storage.local.get = (_keys, cb) => cb({ [SETTINGS_KEY]: storedSettings });
    chromeGlobal.downloads = {
      download: (options, cb) => {
        downloads.push(options);
        if (onDownload) {
          onDownload(options, cb);
          return;
        }
        cb?.(nextId++);
      },
      onChanged: {
        addListener: (fn) => void changeListeners.add(fn),
        removeListener: (fn) => void changeListeners.delete(fn),
      },
    };
    // Default to Chrome MV3 service-worker environment (no URL.createObjectURL).
    // @ts-expect-error -- absent in Chrome service workers
    URL.createObjectURL = undefined;
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    chromeGlobal.runtime.lastError = undefined;
    chromeGlobal.storage.local.get = originalStorageGet;
    chromeGlobal.downloads = originalDownloads;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('startFileDownload()', () => {
    it('keeps data: URLs in Chrome service workers and fires onEnd on completion', async () => {
      const onEnd = vi.fn();
      const result = await startFileDownload(
        { url: 'data:text/markdown;charset=utf-8,hello', filename: 'post.md', saveAs: false },
        onEnd
      );

      expect(result).toEqual({ downloadId: 1 });
      expect(downloads[0].url).toBe('data:text/markdown;charset=utf-8,hello');
      expect(changeListeners.size).toBe(1);
      expect(onEnd).not.toHaveBeenCalled();

      // Unrelated id or in-progress state does not end the listener.
      for (const l of changeListeners) l({ id: 99, state: { current: 'complete' } });
      for (const l of changeListeners) l({ id: 1, state: { current: 'in_progress' } });
      expect(onEnd).not.toHaveBeenCalled();

      for (const l of changeListeners) l({ id: 1, state: { current: 'complete' } });
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(changeListeners.size).toBe(0);
    });

    it('converts data: URLs to blob: URLs when URL.createObjectURL exists (Firefox) and revokes on end', async () => {
      let capturedBlob: Blob | undefined;
      const revoked: string[] = [];
      URL.createObjectURL = (blob: Blob) => {
        capturedBlob = blob;
        return 'blob:moz-extension://uuid/1';
      };
      URL.revokeObjectURL = (url: string) => void revoked.push(url);

      const onEnd = vi.fn();
      const result = await startFileDownload(
        { url: 'data:text/plain;charset=utf-8,' + encodeURIComponent('café'), filename: 'note.txt' },
        onEnd
      );

      expect(result).toEqual({ downloadId: 1 });
      expect(downloads[0].url).toBe('blob:moz-extension://uuid/1');
      expect(await capturedBlob!.text()).toBe('café');
      expect(revoked).toEqual([]);

      for (const l of changeListeners) l({ id: 1, state: { current: 'interrupted' } });
      expect(revoked).toEqual(['blob:moz-extension://uuid/1']);
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(changeListeners.size).toBe(0);
    });

    it('returns an error and revokes the blob URL when chrome.runtime.lastError is set', async () => {
      const revoked: string[] = [];
      URL.createObjectURL = () => 'blob:moz-extension://uuid/2';
      URL.revokeObjectURL = (url: string) => void revoked.push(url);
      onDownload = (_opts, cb) => {
        chromeGlobal.runtime.lastError = { message: 'USER_CANCELED' };
        cb?.(undefined);
      };

      const result = await startFileDownload({
        url: 'data:text/plain;charset=utf-8,x',
        filename: 'x.txt',
      });

      expect(result).toEqual({ error: 'USER_CANCELED' });
      expect(revoked).toEqual(['blob:moz-extension://uuid/2']);
      expect(changeListeners.size).toBe(0);
    });

    it('returns a fallback error when no downloadId is provided and no lastError is set', async () => {
      onDownload = (_opts, cb) => cb?.(undefined);

      const result = await startFileDownload({
        url: 'https://pbs.twimg.com/media/a.jpg',
        filename: 'a.jpg',
      });

      expect(result).toEqual({ error: 'Download did not start' });
    });

    it('catches synchronous throws from chrome.downloads.download and revokes any blob URL', async () => {
      const revoked: string[] = [];
      URL.createObjectURL = () => 'blob:moz-extension://uuid/3';
      URL.revokeObjectURL = (url: string) => void revoked.push(url);
      onDownload = () => {
        throw new Error('Access denied for URL');
      };

      const result = await startFileDownload({
        url: 'data:text/plain;charset=utf-8,x',
        filename: 'x.txt',
      });

      expect(result).toEqual({ error: 'Access denied for URL' });
      expect(revoked).toEqual(['blob:moz-extension://uuid/3']);
    });
  });

  describe('handleDownloadMd() — loose files', () => {
    it('downloads the main file with default markdown mime and sanitized path', async () => {
      const res = await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: '# Hello world',
        filename: '../../etc/post.md',
      });

      expect(res).toEqual({ success: true, downloadId: 1 });
      expect(downloads).toEqual([
        {
          url: 'data:text/markdown;charset=utf-8,%23%20Hello%20world',
          filename: 'etc/post.md',
          saveAs: false,
        },
      ]);
    });

    it('respects a custom mime and prepends the configured downloadFolder from settings', async () => {
      storedSettings = { downloadFolder: '../XClipper/Saved' };

      const res = await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: '{"ok":true}',
        filename: 'post.json',
        mime: 'application/json',
      });

      expect(res).toEqual({ success: true, downloadId: 1 });
      expect(downloads).toEqual([
        {
          url: 'data:application/json;charset=utf-8,%7B%22ok%22%3Atrue%7D',
          filename: 'XClipper/Saved/post.json',
          saveAs: false,
        },
      ]);
    });

    it('downloads only allowlisted loose images with sanitized paths and tolerates image errors without blocking the main file', async () => {
      storedSettings = { downloadFolder: 'XClipper' };
      onDownload = (opts, cb) => {
        if (opts.url.includes('THROW')) {
          throw new Error('image refused');
        }
        if (opts.url.includes('LASTERR')) {
          chromeGlobal.runtime.lastError = { message: 'NETWORK_FAILED' };
          cb?.(undefined);
          chromeGlobal.runtime.lastError = undefined;
          return;
        }
        cb?.(nextId++);
      };

      const res = await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: '# Post',
        filename: 'post.md',
        images: [
          { url: 'https://evil.example.com/blocked.jpg', filename: 'post/blocked.jpg' },
          { url: 'https://pbs.twimg.com/media/THROW.jpg', filename: '../../../throw.jpg' },
          { url: 'https://pbs.twimg.com/media/LASTERR.jpg', filename: 'post/lasterr.jpg' },
          { url: 'https://video.twimg.com/amplify_video/1/vid/clip.mp4', filename: 'post/clip.mp4' },
        ],
      });

      expect(res).toEqual({ success: true, downloadId: 2 });
      expect(downloads).toEqual([
        {
          url: 'https://pbs.twimg.com/media/THROW.jpg',
          filename: 'XClipper/throw.jpg',
          saveAs: false,
        },
        {
          url: 'https://pbs.twimg.com/media/LASTERR.jpg',
          filename: 'XClipper/post/lasterr.jpg',
          saveAs: false,
        },
        {
          url: 'https://video.twimg.com/amplify_video/1/vid/clip.mp4',
          filename: 'XClipper/post/clip.mp4',
          saveAs: false,
        },
        {
          url: 'data:text/markdown;charset=utf-8,%23%20Post',
          filename: 'XClipper/post.md',
          saveAs: false,
        },
      ]);
    });

    it('returns { success: false, error } when the main download fails', async () => {
      onDownload = (_opts, cb) => {
        chromeGlobal.runtime.lastError = { message: 'DISK_FULL' };
        cb?.(undefined);
      };

      const res = await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: '# Post',
        filename: 'post.md',
      });

      expect(res).toEqual({ success: false, error: 'DISK_FULL' });
    });
  });

  describe('handleDownloadMd() — Single zip mode', () => {
    const bytes = (...n: number[]): Uint8Array => new Uint8Array(n);

    it('packs Markdown plus allowlisted media into one .zip archive under the configured downloadFolder', async () => {
      storedSettings = { downloadFolder: 'Archives' };
      const fetched: string[] = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        fetched.push(url);
        const body = url.endsWith('.mp4') ? bytes(1, 2, 3) : bytes(0, 255, 80, 75);
        return new Response(body, { status: 200 });
      }) as typeof fetch;

      const res = await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: '# Post\n\n![Image](post-123/AAA.jpg)',
        filename: 'post-123.md',
        zip: true,
        images: [
          { url: 'https://pbs.twimg.com/media/AAA?format=jpg&name=large', filename: 'post-123/AAA.jpg' },
          { url: 'https://video.twimg.com/amplify_video/1/vid/720x1280/BBB.mp4', filename: 'post-123/BBB.mp4' },
          { url: 'https://evil.example.com/x.jpg', filename: 'post-123/evil.jpg' },
        ],
      });

      expect(res).toEqual({ success: true, downloadId: 1 });
      expect(fetched).toEqual([
        'https://pbs.twimg.com/media/AAA?format=jpg&name=large',
        'https://video.twimg.com/amplify_video/1/vid/720x1280/BBB.mp4',
      ]);
      expect(downloads).toHaveLength(1);
      expect(downloads[0].filename).toBe('Archives/post-123.zip');

      const entries = readZipDataUrl(downloads[0].url);
      expect(entries.map((e) => e.name)).toEqual(['post-123.md', 'post-123/AAA.jpg', 'post-123/BBB.mp4']);
      expect(entries[0].text).toBe('# Post\n\n![Image](post-123/AAA.jpg)');
      expect(entries[1].bytes).toEqual(bytes(0, 255, 80, 75));
      expect(entries[2].bytes).toEqual(bytes(1, 2, 3));
    });

    it('keeps Markdown and surviving media when a media fetch returns non-OK or throws', async () => {
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('GONE')) return new Response(null, { status: 404 });
        if (url.includes('ERR')) throw new Error('network error');
        return new Response(bytes(7), { status: 200 });
      }) as typeof fetch;

      const res = await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: '# Post',
        filename: 'post.md',
        zip: true,
        images: [
          { url: 'https://pbs.twimg.com/media/GONE?format=jpg', filename: 'post/gone.jpg' },
          { url: 'https://pbs.twimg.com/media/ERR?format=jpg', filename: 'post/err.jpg' },
          { url: 'https://pbs.twimg.com/media/OK?format=jpg', filename: 'post/ok.jpg' },
        ],
      });

      expect(res).toEqual({ success: true, downloadId: 1 });
      const entries = readZipDataUrl(downloads[0].url);
      expect(entries.map((e) => e.name)).toEqual(['post.md', 'post/ok.jpg']);
      expect(entries[1].bytes).toEqual(bytes(7));
    });

    it('strips traversal segments and deduplicates entry names inside the archive', async () => {
      globalThis.fetch = vi.fn(async () => new Response(bytes(1), { status: 200 })) as typeof fetch;

      await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: '# Post',
        filename: '../../etc/passwd.md',
        zip: true,
        images: [
          { url: 'https://pbs.twimg.com/media/ONE?format=jpg', filename: '../../../same.jpg' },
          { url: 'https://pbs.twimg.com/media/TWO?format=jpg', filename: 'same.jpg' },
        ],
      });

      expect(downloads[0].filename).toBe('etc/passwd.zip');
      const entries = readZipDataUrl(downloads[0].url);
      expect(entries.map((e) => e.name)).toEqual(['etc/passwd.md', 'same.jpg']);
    });

    it.each([
      ['post-123.md', 'post-123.zip'],
      ['post-123.json', 'post-123.zip'],
      ['post-123', 'post-123.zip'],
      ['2026.08.28-post.md', '2026.08.28-post.zip'],
    ])('derives archive filename %s → %s', async (input, expected) => {
      await handleDownloadMd({
        action: 'DOWNLOAD_MD',
        content: 'body',
        filename: input,
        zip: true,
      });

      expect(downloads[0].filename).toBe(expected);
    });
  });
});
