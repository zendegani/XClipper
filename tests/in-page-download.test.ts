// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_KEY, type ReviewState } from '../src/shared/review-prompt';
import { SETTINGS_KEY } from '../src/shared/settings';
import type { DownloadRequest, DownloadResponse } from '../src/types/messages';
import {
  disposeContentHarnesses,
  mountContentHarness,
  type ContentHarness,
} from './helpers/content-harness';

// The XClipper button on a post and the right-click "Download tweet as …"
// items download a file without the popup. They must show the background's
// answer, not "Downloaded!" for every request.

const POSTER = 'https://pbs.twimg.com/amplify_video_thumb/333/img/Poster.jpg';
const MP4 = 'https://video.twimg.com/amplify_video/333/vid/avc1/1280x720/Clip.mp4';

function tweetHtml(media = ''): string {
  return `
    <article role="article">
      <div data-testid="User-Name">
        <a href="/alice"><span>Alice</span></a>
        <a href="/alice"><span>@alice</span></a>
      </div>
      <a href="/alice/status/222"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
      <div data-testid="tweetText"><span>A tweet</span></div>
      ${media}
    </article>
  `;
}

// tests/setup.ts makes chrome.i18n.getMessage return the key, so the success
// toast reads 'downloaded'.
function toastText(): string {
  return [...document.body.children]
    .filter((el) => el.tagName === 'DIV')
    .map((el) => el.textContent)
    .join('|');
}

describe('in-page exports', () => {
  let harness: ContentHarness;
  let answer: DownloadResponse;
  let videoUrls: [string, string][];

  function autoExtract(subAction: string): Promise<unknown> {
    return harness.dispatchMessage({ action: 'XCLIPPER_AUTOEXTRACT', subAction }).promise;
  }

  function buildTweet(media = ''): void {
    document.body.innerHTML = tweetHtml(media);
    harness.setLocation('/alice/status/222');
  }

  beforeEach(() => {
    answer = { success: true, downloadId: 1 };
    videoUrls = [];
    harness = mountContentHarness({
      pathname: '/alice/status/222',
      html: tweetHtml(),
      onSendMessage: (msg, cb) => {
        if (msg.action === 'DOWNLOAD_MD') cb?.(answer);
        else if (msg.action === 'RESOLVE_VIDEO_URLS') cb?.({ urls: videoUrls });
        else cb?.(undefined);
      },
    });
  });

  afterEach(() => {
    disposeContentHarnesses();
  });

  describe('in-page download', () => {
    for (const subAction of ['download', 'txt']) {
      it(`shows the error when the ${subAction} download fails`, async () => {
        answer = { success: false, error: 'Disk full' };
        await autoExtract(subAction);
        expect(harness.runtimeSendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'DOWNLOAD_MD' }),
          expect.any(Function)
        );
        expect(toastText()).toBe('Disk full');
      });

      it(`shows the success toast when the ${subAction} download works`, async () => {
        answer = { success: true, downloadId: 1 };
        await autoExtract(subAction);
        expect(toastText()).toBe('downloaded');
      });
    }

    describe('with Save locally set to Media', () => {
      const VIDEO = `
        <div data-testid="tweetPhoto">
          <div data-testid="videoPlayer"><video poster="${POSTER}"></video></div>
        </div>`;

      beforeEach(() => {
        buildTweet(VIDEO);
        harness.storageLocal[SETTINGS_KEY] = { downloadImages: true, saveVideos: true };
        answer = { success: true, downloadId: 1 };
      });

      function downloadRequest(): DownloadRequest {
        const call = harness.runtimeSendMessage.mock.calls.find(
          ([msg]) => msg.action === 'DOWNLOAD_MD'
        );
        return call![0] as unknown as DownloadRequest;
      }

      it('saves the video next to the Markdown, as the popup does', async () => {
        videoUrls = [['/amplify_video_thumb/333/img/poster.jpg', MP4]];
        await autoExtract('download');

        expect(harness.runtimeSendMessage).toHaveBeenCalledWith(
          { action: 'RESOLVE_VIDEO_URLS', tweetId: '222' },
          expect.any(Function)
        );
        const req = downloadRequest();
        expect(req.images).toContainEqual({
          url: MP4,
          filename: expect.stringMatching(/\/Clip\.mp4$/),
        });
        expect(req.content).toMatch(/\[▶ Video\]\([^)]*\/Clip\.mp4\)/);
        expect(toastText()).toBe('downloaded');
      });

      it('resolves the video and downloads a valid .jpg poster when the DOM uses ?format=webp', async () => {
        const WEBP_POSTER =
          'https://pbs.twimg.com/amplify_video_thumb/333/img/Poster?format=webp&name=medium';
        buildTweet(`
          <div data-testid="tweetPhoto">
            <div data-testid="videoPlayer"><video poster="${WEBP_POSTER}"></video></div>
          </div>`);
        videoUrls = [['/amplify_video_thumb/333/img/poster.jpg', MP4]];
        await autoExtract('download');

        const req = downloadRequest();
        expect(req.images).toContainEqual({
          url: POSTER,
          filename: expect.stringMatching(/\/Poster\.jpg$/),
        });
        expect(req.images?.some((i) => i.url.endsWith('.webp'))).toBe(false);
        expect(req.images).toContainEqual({
          url: MP4,
          filename: expect.stringMatching(/\/Clip\.mp4$/),
        });
        expect(req.content).toMatch(/!\[🎥 Video\]\([^)]*\/Poster\.jpg\)/);
        expect(req.content).toMatch(/\[▶ Video\]\([^)]*\/Clip\.mp4\)/);
        expect(toastText()).toBe('downloaded');
      });

      it('keeps the video as a link and says so when it cannot resolve it', async () => {
        await autoExtract('download');

        const req = downloadRequest();
        expect(req.images?.some((i) => i.url.endsWith('.mp4'))).toBeFalsy();
        expect(toastText()).toBe('video_unresolved');
      });

      it('does not ask for the video when Save locally is Images', async () => {
        harness.storageLocal[SETTINGS_KEY] = { downloadImages: true, saveVideos: false };
        await autoExtract('download');

        expect(harness.runtimeSendMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({ action: 'RESOLVE_VIDEO_URLS' }),
          expect.any(Function)
        );
      });
    });
  });

  // Add to Obsidian hands the note over through the clipboard (issue #181). If
  // the copy fails, opening Obsidian would make a note out of whatever the
  // clipboard held before, so it must stay closed. Copy must not claim success.
  describe('in-page clipboard exports', () => {
    const writeText = vi.fn<(text: string) => Promise<void>>();
    const open = vi.fn();

    beforeEach(() => {
      writeText.mockReset().mockResolvedValue(undefined);
      open.mockReset();
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      window.open = open as typeof window.open;
      document.execCommand = vi.fn(() => false);
    });

    it('copies the note and opens Obsidian with a short clipboard link', async () => {
      await autoExtract('obsidian');

      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('A tweet'));
      expect(open).toHaveBeenCalledWith(
        expect.stringMatching(/^obsidian:\/\/new\?file=[^&]+&clipboard$/),
        '_blank',
        'noopener'
      );
      expect(toastText()).toBe('obsidian_opened');
    });

    it('does not open Obsidian when the copy fails', async () => {
      writeText.mockRejectedValue(new Error('Document is not focused.'));
      await autoExtract('obsidian');

      expect(open).not.toHaveBeenCalled();
      expect(toastText()).toBe('obsidian_copy_failed');
    });

    for (const subAction of ['copy', 'copy-txt']) {
      it(`says so when ${subAction} cannot reach the clipboard and does not record an export`, async () => {
        writeText.mockRejectedValue(new Error('Document is not focused.'));
        await autoExtract(subAction);
        expect(toastText()).toBe('copy_failed');
        expect(harness.storageLocal[REVIEW_KEY]).toBeUndefined();
      });

      it(`confirms ${subAction} and records the export when the clipboard takes it`, async () => {
        await autoExtract(subAction);
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining('A tweet'));
        expect(toastText()).toBe('copied');
        await vi.waitFor(() =>
          expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1)
        );
      });
    }
  });

  describe('in-page export failures', () => {
    it('says why when the post cannot be extracted', async () => {
      harness.setLocation('/home');
      await autoExtract('download');

      expect(harness.runtimeSendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: 'DOWNLOAD_MD' }),
        expect.any(Function)
      );
      expect(toastText()).toMatch(/^Not on an X\.com status page/);
    });
  });
});
