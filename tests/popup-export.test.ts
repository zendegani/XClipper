// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DownloadRequest,
  DownloadResponse,
  SingleExportRequest,
  SingleExportState,
} from '../src/types/messages';
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/settings';
import {
  disposeContentHarnesses,
  mountContentHarness,
  type ContentHarness,
  type MockContentPort,
} from './helpers/content-harness';

// A popup export must not be lost when the popup closes before it ends (issue
// #191). While the popup is open, it gets the post and does the last step
// itself. When it closes first, the content script does that step and shows a
// toast. A popup opened again in the meantime sees that the export continues.

const TWEET_HTML = `
  <article role="article">
    <div data-testid="User-Name">
      <a href="/alice"><span>Alice</span></a>
      <a href="/alice"><span>@alice</span></a>
    </div>
    <a href="/alice/status/222"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
    <div data-testid="tweetText"><span>A tweet</span></div>
  </article>
`;

function request(
  target: SingleExportRequest['target'],
  format: SingleExportRequest['format'] = 'md',
  settings: Partial<Settings> = {}
): SingleExportRequest {
  return { action: 'SINGLE_EXPORT', target, format, settings: { ...DEFAULT_SETTINGS, ...settings } };
}

function toastText(): string {
  return [...document.body.children]
    .filter((el) => el.tagName === 'DIV')
    .map((el) => el.textContent)
    .join('|');
}

// Resolves when the export a closed popup left behind has ended.
function exportEnded(watcher: MockContentPort): Promise<void> {
  return new Promise((resolve) => {
    const check = () =>
      watcher.received.some(
        (m) =>
          (m as SingleExportState).action === 'SINGLE_EXPORT_STATE' &&
          (m as SingleExportState).busy === null
      )
        ? resolve()
        : setTimeout(check, 5);
    check();
  });
}

describe('popup export', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>();
  const open = vi.fn();
  let harness: ContentHarness;
  let downloadAnswer: DownloadResponse;
  let downloadHeld: Promise<void>;

  function downloads(): DownloadRequest[] {
    return harness.runtimeSendMessage.mock.calls
      .map(([msg]) => msg as unknown as DownloadRequest)
      .filter((msg) => msg.action === 'DOWNLOAD_MD');
  }

  beforeEach(() => {
    downloadAnswer = { success: true, downloadId: 1 };
    downloadHeld = Promise.resolve();
    writeText.mockReset().mockResolvedValue(undefined);
    open.mockReset();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    window.open = open as typeof window.open;
    harness = mountContentHarness({
      pathname: '/alice/status/222',
      html: TWEET_HTML,
      onSendMessage: (msg, cb) => {
        if (msg.action === 'DOWNLOAD_MD') void downloadHeld.then(() => cb?.(downloadAnswer));
        else cb?.(undefined);
      },
    });
  });

  afterEach(() => {
    disposeContentHarnesses();
  });

  it('gives the post to the open popup and does not export it itself', async () => {
    const popup = harness.openPort();
    popup.send(request('download'));
    const result = await popup.next<{ response: { success: boolean; data?: { markdown: string } } }>(
      'SINGLE_EXPORT_RESULT'
    );
    expect(result.response.success).toBe(true);
    expect(result.response.data?.markdown).toContain('A tweet');

    popup.send({ action: 'SINGLE_EXPORT_CLAIM' });
    popup.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(downloads()).toHaveLength(0);
    expect(toastText()).toBe('');
  });

  it('downloads the post itself when the popup closes during the export', async () => {
    const popup = harness.openPort();
    popup.send(request('download', 'md', { filenameTemplate: 'from-popup-{id}' }));
    popup.close();
    const watcher = harness.openPort();
    await exportEnded(watcher);

    // The popup's form, not the saved settings, decides the file.
    expect(downloads()).toEqual([expect.objectContaining({ filename: 'from-popup-222.md' })]);
    expect(downloads()[0].content).toContain('A tweet');
    expect(toastText()).toBe('downloaded');
  });

  it('downloads the post itself when the popup closes after it got the post', async () => {
    const popup = harness.openPort();
    popup.send(request('download'));
    await popup.next('SINGLE_EXPORT_RESULT');
    popup.close();
    const watcher = harness.openPort();
    await exportEnded(watcher);

    expect(downloads()).toHaveLength(1);
    expect(toastText()).toBe('downloaded');
  });

  it('copies the note and opens Obsidian when the popup closes', async () => {
    const popup = harness.openPort();
    popup.send(request('obsidian'));
    popup.close();
    const watcher = harness.openPort();
    await exportEnded(watcher);

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('A tweet'));
    expect(open).toHaveBeenCalledWith(
      expect.stringMatching(/^obsidian:\/\/new\?file=/),
      '_blank',
      'noopener'
    );
    expect(toastText()).toBe('obsidian_opened');
  });

  it('uses the selected format when the popup closes', async () => {
    const popup = harness.openPort();
    popup.send(request('download', 'txt'));
    popup.close();
    const watcher = harness.openPort();
    await exportEnded(watcher);

    expect(downloads()).toEqual([expect.objectContaining({ filename: 'alice-222.txt' })]);
  });

  it('tells a popup opened again that the export continues', async () => {
    const popup = harness.openPort();
    popup.send(request('copy'));
    popup.close();
    const reopened = harness.openPort();

    expect(reopened.received[0]).toEqual({ action: 'SINGLE_EXPORT_STATE', busy: 'copy' });
    await exportEnded(reopened);
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('A tweet'));
    expect(toastText()).toBe('copied');
  });

  // The popup's own download goes through the content script, because the
  // background can take long to answer (zip mode fetches the media first).
  const fileRequest: DownloadRequest = {
    action: 'DOWNLOAD_MD',
    content: '# Note',
    filename: 'note.md',
  };

  it('answers the open popup with the download result', async () => {
    const popup = harness.openPort();
    popup.send(request('download'));
    await popup.next('SINGLE_EXPORT_RESULT');
    popup.send({ action: 'SINGLE_EXPORT_DOWNLOAD', request: fileRequest });

    expect(await popup.next('SINGLE_EXPORT_DOWNLOADED')).toEqual({
      action: 'SINGLE_EXPORT_DOWNLOADED',
      error: null,
    });
    expect(downloads()).toEqual([fileRequest]);
    expect(toastText()).toBe('');
  });

  it('shows the download error on the page when the popup closed before the answer', async () => {
    let release = () => {};
    downloadHeld = new Promise((r) => (release = r));
    downloadAnswer = { success: false, error: 'Disk full' };
    const popup = harness.openPort();
    popup.send(request('download'));
    await popup.next('SINGLE_EXPORT_RESULT');
    popup.send({ action: 'SINGLE_EXPORT_DOWNLOAD', request: fileRequest });
    popup.close();

    const reopened = harness.openPort();
    expect(reopened.received[0]).toEqual({ action: 'SINGLE_EXPORT_STATE', busy: 'download' });
    release();
    await exportEnded(reopened);

    // Only the popup's download, not a second one from the content script.
    expect(downloads()).toEqual([fileRequest]);
    expect(toastText()).toBe('Disk full');
  });

  // A popup opened again can send a click before SINGLE_EXPORT_STATE reaches
  // it. A second export would open a second helper window.
  it('refuses a second export while one runs', async () => {
    const popup = harness.openPort();
    popup.send(request('copy'));
    popup.close();
    const reopened = harness.openPort();
    reopened.send(request('download'));
    await exportEnded(reopened);

    expect(reopened.received.filter((m) => (m as SingleExportState).busy === 'copy')).toHaveLength(
      2
    );
    expect(
      reopened.received.some((m) => (m as { action: string }).action === 'SINGLE_EXPORT_RESULT')
    ).toBe(false);
    expect(downloads()).toHaveLength(0);
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('tells a new popup nothing when no export runs', () => {
    expect(harness.openPort().received).toEqual([]);
  });

  it('shows the error on the page when the export fails after the popup closed', async () => {
    harness.setLocation('/home');
    const popup = harness.openPort();
    popup.send(request('download'));
    popup.close();
    const watcher = harness.openPort();
    await exportEnded(watcher);

    expect(downloads()).toHaveLength(0);
    expect(toastText()).toMatch(/^Not on an X\.com status page/);
  });
});
