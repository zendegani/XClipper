import { describe, expect, it } from 'vitest';
import {
  BATCH_MARKER,
  FULLTEXT_MARKER,
  appendAutoTriggerMarker,
  fullTextMarkerHash,
  isBatchMarkerHash,
  isStatusUrl,
  normalizeStatusUrl,
  pageFromUrl,
  pageSourceOfPath,
  parseAutoTriggerHash,
  parseFullTextHash,
  statusIdOf,
  stripAutoTriggerMarker,
  type AutoExtractAction,
} from '../src/shared/x-routes';

// The route table these cover is the one X broke when it moved Bookmarks and
// Likes under the History hub: both batch sources went quiet, with no error to
// notice, because the matchers simply stopped matching.

describe('pageSourceOfPath() — History hub', () => {
  // Bookmarks is the hub's default tab and has no path of its own: selecting it
  // returns to the bare path, which is therefore the bookmarks page itself.
  it('reads the hub root as Bookmarks', () => {
    expect(pageSourceOfPath('/i/history')).toEqual({ source: 'bookmarks' });
  });

  it('reads the hub Likes tab as Likes, with no handle', () => {
    expect(pageSourceOfPath('/i/history/likes')).toEqual({ source: 'likes' });
  });

  it('does not let the hub root swallow its Likes tab', () => {
    // `/i/history` must be matched exactly, not by prefix, or the longer path
    // resolves to Bookmarks and every liked post exports into a bookmarks run.
    expect(pageSourceOfPath('/i/history/likes')?.source).toBe('likes');
  });

  // Bookmarks and Likes are the only tabs on the web hub today, but the mobile
  // app already has Videos and Articles and the web rollout is expected to
  // follow. Those hold watch/read history, not saved posts — harvesting them as
  // bookmarks would export things the user never saved. Prefix-matching the hub
  // would do exactly that the day they land.
  it.each(['/i/history/videos', '/i/history/articles'])(
    'refuses to harvest the %s tab if the web rollout adds it',
    (path) => {
      expect(pageSourceOfPath(path)).toBeNull();
    }
  );

  it('ignores a trailing slash', () => {
    expect(pageSourceOfPath('/i/history/')).toEqual({ source: 'bookmarks' });
    expect(pageSourceOfPath('/i/history/likes/')).toEqual({ source: 'likes' });
  });
});

describe('pageSourceOfPath() — pre-History routes', () => {
  it('still reads the old Bookmarks path', () => {
    expect(pageSourceOfPath('/i/bookmarks')).toEqual({ source: 'bookmarks' });
  });

  it('still reads a bookmark folder', () => {
    expect(pageSourceOfPath('/i/bookmarks/1584645550433751040')).toEqual({
      source: 'bookmarks',
    });
  });

  it('still reads the old Likes route, keeping the handle', () => {
    // Only ever your own handle — X made likes private years ago. The handle
    // keys the dedupe set, so switching X accounts starts a fresh harvest
    // rather than inheriting the previous account's.
    expect(pageSourceOfPath('/jack/likes')).toEqual({
      source: 'likes',
      handle: 'jack',
    });
  });
});

describe('pageSourceOfPath() — profiles and timeline', () => {
  it('reads the home feed as the timeline', () => {
    expect(pageSourceOfPath('/home')).toEqual({ source: 'timeline' });
  });

  it('reads a bare handle as that profile', () => {
    expect(pageSourceOfPath('/jack')).toEqual({ source: 'profile', handle: 'jack' });
  });

  it('reads the Reposts tab as that profile', () => {
    expect(pageSourceOfPath('/jack/reposts')).toEqual({ source: 'profile', handle: 'jack' });
    expect(pageSourceOfPath('/settings/reposts')).toBeNull();
  });

  it('preserves the handle as written, for display', () => {
    expect(pageSourceOfPath('/ElonMusk')?.handle).toBe('ElonMusk');
  });

  // App surfaces sit at the same depth as a handle. Treating one as a profile
  // would arm the export against a page with no posts to collect.
  it.each([
    '/explore',
    '/notifications',
    '/messages',
    '/settings',
    '/jobs',
    '/communities',
    '/i',
  ])('does not mistake %s for a profile', (path) => {
    expect(pageSourceOfPath(path)).toBeNull();
  });

  it('does not mistake a reserved path with /likes for a Likes page', () => {
    expect(pageSourceOfPath('/settings/likes')).toBeNull();
  });

  it.each([
    '/jack/status/20',
    '/jack/media',
    '/jack/with_replies',
    '/i/bookmarksfoo',
    '/search',
    '/',
  ])('returns null for %s', (path) => {
    expect(pageSourceOfPath(path)).toBeNull();
  });
});

describe('statusIdOf', () => {
  it('extracts the numeric status id', () => {
    expect(statusIdOf('https://x.com/a/status/42#xclipper=batch')).toBe('42');
    expect(statusIdOf('https://x.com/a')).toBeNull();
  });
});

describe('normalizeStatusUrl', () => {
  it('strips sub-paths beyond /status/<id>', () => {
    expect(normalizeStatusUrl('https://x.com/user/status/123/photo/1')).toBe(
      'https://x.com/user/status/123'
    );
    expect(normalizeStatusUrl('https://x.com/user/status/123/history')).toBe(
      'https://x.com/user/status/123'
    );
  });

  it('drops query and hash', () => {
    expect(normalizeStatusUrl('https://x.com/user/status/123?s=20#xclipper=1')).toBe(
      'https://x.com/user/status/123'
    );
  });

  it('rejects non-status and non-x.com URLs', () => {
    expect(normalizeStatusUrl('https://x.com/user')).toBeNull();
    expect(normalizeStatusUrl('https://example.com/user/status/123')).toBeNull();
    expect(normalizeStatusUrl('not a url')).toBeNull();
  });
});

describe('isStatusUrl', () => {
  it('accepts clippable x.com status URLs including /i/web/status/', () => {
    expect(isStatusUrl('https://x.com/karpathy/status/12345')).toBe(true);
    expect(isStatusUrl('https://www.x.com/karpathy/status/12345/photo/1')).toBe(true);
    expect(isStatusUrl('https://x.com/i/web/status/12345')).toBe(true);
  });

  it('rejects non-status pages, query spoofs, and non-x.com hosts', () => {
    expect(isStatusUrl(undefined)).toBe(false);
    expect(isStatusUrl('')).toBe(false);
    expect(isStatusUrl('https://x.com/home')).toBe(false);
    expect(isStatusUrl('https://x.com/i/history')).toBe(false);
    expect(isStatusUrl('https://x.com/search?q=/status/123')).toBe(false);
    expect(isStatusUrl('https://example.com/alice/status/123')).toBe(false);
    expect(isStatusUrl('chrome://extensions/')).toBe(false);
  });
});

const ALL_AUTO_ACTIONS: AutoExtractAction[] = [
  'copy-txt',
  'download',
  'copy',
  'obsidian',
  'pdf',
  'txt',
  'html',
  'json',
  'csv',
];

describe('auto-trigger URL marker codec', () => {
  it.each(ALL_AUTO_ACTIONS)(
    'round-trips action %s with and without &xclipper_single=1',
    (action) => {
      const base = 'https://x.com/alice/status/12345';

      const multi = appendAutoTriggerMarker(base, action, false);
      expect(multi).toBe(`${base}#xclipper=${action}`);
      expect(parseAutoTriggerHash(new URL(multi).hash)).toEqual({ action, single: false });
      expect(stripAutoTriggerMarker(multi)).toBe(base);
      expect(stripAutoTriggerMarker(new URL(multi).hash)).toBe('');

      const single = appendAutoTriggerMarker(base, action, true);
      expect(single).toBe(`${base}#xclipper=${action}&xclipper_single=1`);
      expect(parseAutoTriggerHash(new URL(single).hash)).toEqual({ action, single: true });
      expect(stripAutoTriggerMarker(single)).toBe(base);
      expect(stripAutoTriggerMarker(new URL(single).hash)).toBe('');
    }
  );

  it('distinguishes copy-txt from copy without prefix truncation', () => {
    expect(parseAutoTriggerHash('#xclipper=copy-txt')).toEqual({
      action: 'copy-txt',
      single: false,
    });
    expect(parseAutoTriggerHash('#xclipper=copy-txt&xclipper_single=1')).toEqual({
      action: 'copy-txt',
      single: true,
    });
    expect(stripAutoTriggerMarker('#xclipper=copy-txt&xclipper_single=1')).toBe('');
    expect(parseAutoTriggerHash('#xclipper=copy-other')).toBeNull();
    expect(stripAutoTriggerMarker('#xclipper=copy-other')).toBe('#xclipper=copy-other');
  });

  it('supports legacy #xclipper=1 as download and strips it cleanly', () => {
    expect(parseAutoTriggerHash('#xclipper=1')).toEqual({ action: 'download', single: false });
    expect(parseAutoTriggerHash('#xclipper=1&xclipper_single=1')).toEqual({
      action: 'download',
      single: true,
    });
    expect(stripAutoTriggerMarker('https://x.com/a/status/1#xclipper=1')).toBe(
      'https://x.com/a/status/1'
    );
  });

  it('strips prior markers on append while preserving unrelated hash params', () => {
    expect(
      appendAutoTriggerMarker(
        'https://x.com/a/status/1#xclipper=copy-txt&xclipper_single=1',
        'download',
        false
      )
    ).toBe('https://x.com/a/status/1#xclipper=download');

    expect(
      appendAutoTriggerMarker(
        'https://x.com/a/status/1#foo=bar&xclipper=copy&xclipper_single=1',
        'obsidian',
        true
      )
    ).toBe('https://x.com/a/status/1#foo=bar&xclipper=obsidian&xclipper_single=1');

    expect(
      appendAutoTriggerMarker(
        'https://x.com/a/status/1#xclipper=copy&foo=bar',
        'pdf',
        false
      )
    ).toBe('https://x.com/a/status/1#foo=bar&xclipper=pdf');

    expect(appendAutoTriggerMarker('https://x.com/a/status/1#', 'copy', false)).toBe(
      'https://x.com/a/status/1#xclipper=copy'
    );
    expect(appendAutoTriggerMarker('https://x.com/a/status/1#&xclipper=copy', 'download', false)).toBe(
      'https://x.com/a/status/1#xclipper=download'
    );
    expect(stripAutoTriggerMarker('https://x.com/a/status/1#xclipper=copy&')).toBe(
      'https://x.com/a/status/1'
    );
  });

  it('handles leading #xclipper_single=1 order and standalone stripping', () => {
    expect(parseAutoTriggerHash('#xclipper_single=1&xclipper=copy')).toEqual({
      action: 'copy',
      single: true,
    });
    expect(stripAutoTriggerMarker('#xclipper_single=1')).toBe('');
  });

  it('preserves unrelated hash segments and ignores non-trigger markers', () => {
    expect(parseAutoTriggerHash('')).toBeNull();
    expect(parseAutoTriggerHash('#')).toBeNull();
    expect(parseAutoTriggerHash('#xclipper=batch')).toBeNull();
    expect(parseAutoTriggerHash('#xclipper=fulltext')).toBeNull();
    expect(parseAutoTriggerHash('#xclipper=fulltext&original=1')).toBeNull();
    expect(parseAutoTriggerHash('#xclipper_single=1')).toBeNull();
    expect(parseAutoTriggerHash('xclipper=copy')).toBeNull();

    expect(stripAutoTriggerMarker('#foo=1&xclipper=copy&bar=2')).toBe('#foo=1&bar=2');
    expect(stripAutoTriggerMarker('#xclipper=batch')).toBe('#xclipper=batch');
    expect(stripAutoTriggerMarker('#xclipper=fulltext&original=1')).toBe(
      '#xclipper=fulltext&original=1'
    );
    expect(stripAutoTriggerMarker('https://x.com/a/status/1?s=20')).toBe(
      'https://x.com/a/status/1?s=20'
    );
  });
});

describe('worker URL marker codec (#xclipper=batch & #xclipper=fulltext)', () => {
  it('exposes exact compatibility marker constants', () => {
    expect(BATCH_MARKER).toBe('#xclipper=batch');
    expect(FULLTEXT_MARKER).toBe('#xclipper=fulltext');
  });

  it('recognizes only #xclipper=batch segments in isBatchMarkerHash', () => {
    expect(isBatchMarkerHash(BATCH_MARKER)).toBe(true);
    expect(isBatchMarkerHash('#foo=1&xclipper=batch')).toBe(true);
    expect(isBatchMarkerHash('#xclipper=batch&foo=1')).toBe(true);
    expect(isBatchMarkerHash('#xclipper=batch2')).toBe(false);
    expect(isBatchMarkerHash('#xclipper=download')).toBe(false);
    expect(isBatchMarkerHash('#xclipper=fulltext')).toBe(false);
    expect(isBatchMarkerHash('xclipper=batch')).toBe(false);
    expect(isBatchMarkerHash('')).toBe(false);
  });

  it('round-trips full-text marker hash with and without original=1', () => {
    expect(fullTextMarkerHash(false)).toBe('#xclipper=fulltext');
    expect(parseFullTextHash(fullTextMarkerHash(false))).toEqual({ original: false });

    expect(fullTextMarkerHash(true)).toBe('#xclipper=fulltext&original=1');
    expect(parseFullTextHash(fullTextMarkerHash(true))).toEqual({ original: true });

    expect(parseFullTextHash('#foo=1&xclipper=fulltext&original=1&bar=2')).toEqual({
      original: true,
    });
    expect(parseFullTextHash('#xclipper=fulltext&original=10')).toEqual({ original: false });
    expect(parseFullTextHash('#xclipper=fulltext2&original=1')).toBeNull();
    expect(parseFullTextHash('#xclipper=download&original=1')).toBeNull();
    expect(parseFullTextHash('#original=1')).toBeNull();
    expect(parseFullTextHash('')).toBeNull();
  });
});

describe('pageFromUrl()', () => {
  it('parses x.com and www.x.com batch source URLs', () => {
    expect(pageFromUrl('https://x.com/i/history')).toEqual({ source: 'bookmarks' });
    expect(pageFromUrl('https://www.x.com/i/history/likes')).toEqual({ source: 'likes' });
    expect(pageFromUrl('https://x.com/karpathy')).toEqual({ source: 'profile', handle: 'karpathy' });
    expect(pageFromUrl('https://x.com/karpathy/reposts?s=20')).toEqual({
      source: 'profile',
      handle: 'karpathy',
    });
    expect(pageFromUrl('http://x.com/home')).toEqual({ source: 'timeline' });
  });

  it('rejects non-x.com hosts, non-http(s) schemes, relative paths, and non-batch pages', () => {
    expect(pageFromUrl(undefined)).toBeNull();
    expect(pageFromUrl('')).toBeNull();
    expect(pageFromUrl('/i/history')).toBeNull();
    expect(pageFromUrl('https://example.com/i/history')).toBeNull();
    expect(pageFromUrl('https://evil-x.com/karpathy')).toBeNull();
    expect(pageFromUrl('https://x.com.evil.com/i/history')).toBeNull();
    expect(pageFromUrl('ftp://x.com/i/history')).toBeNull();
    expect(pageFromUrl('https://x.com/alice/status/123')).toBeNull();
    expect(pageFromUrl('not a url')).toBeNull();
  });
});
