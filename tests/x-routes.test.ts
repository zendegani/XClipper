import { describe, expect, it } from 'vitest';
import { isStatusUrl, normalizeStatusUrl, pageSourceOfPath, statusIdOf } from '../src/shared/x-routes';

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
