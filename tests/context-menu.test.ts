import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildBackgroundRoutes,
  handleContextMenuClick,
  registerContextMenus,
} from '../src/background/bootstrap';
import { dispatch } from '../src/background/router';

type MenuItem = chrome.contextMenus.CreateProperties;
type Click = { linkUrl?: string; srcUrl?: string; selection?: boolean };

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
const originalContextMenus = chromeGlobal.contextMenus;
const originalTabs = chromeGlobal.tabs;

const matches = (patterns: string[], url: string): boolean =>
  patterns.some((p) => {
    const literal = p.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp('^' + literal.join('.*') + '$').test(url);
  });

// Each browser's rule for showing an item, from their source: Chrome's
// ExtensionContextAndPatternMatch and Firefox's enabledForContext.
// srcUrl stands for an image under the cursor.
const shows = {
  chrome: (item: MenuItem, click: Click): boolean => {
    const has = (c: chrome.contextMenus.ContextType): boolean => !!item.contexts?.includes(c);
    const targets = item.targetUrlPatterns ?? ['*'];
    if (click.selection && has('selection')) return true;
    if (click.linkUrl && has('link') && matches(targets, click.linkUrl)) return true;
    if (click.srcUrl && has('image') && matches(targets, click.srcUrl)) return true;
    return !click.linkUrl && !click.srcUrl && !click.selection && has('page');
  },
  firefox: (item: MenuItem, click: Click): boolean => {
    const contexts = [
      ...(click.linkUrl ? ['link'] : []),
      ...(click.srcUrl ? ['image'] : []),
      ...(click.selection ? ['selection'] : []),
    ];
    if (contexts.length === 0) contexts.push('page');
    if (!contexts.some((c) => item.contexts?.includes(c as chrome.contextMenus.ContextType))) return false;
    const targets = [click.linkUrl, click.srcUrl].filter((u): u is string => !!u);
    return !item.targetUrlPatterns || targets.some((u) => matches(item.targetUrlPatterns!, u));
  },
};

describe('context menu', () => {
  let created: MenuItem[];
  let opened: string[];
  let sendMessage: ReturnType<typeof vi.fn>;
  const routes = buildBackgroundRoutes();
  const xSender = {
    id: 'test-extension',
    url: 'https://x.com/home',
  } as chrome.runtime.MessageSender;

  beforeEach(() => {
    created = [];
    opened = [];
    sendMessage = vi.fn();
    chromeGlobal.contextMenus = {
      create: (item: MenuItem) => void created.push(item),
      removeAll: (cb: () => void) => cb(),
      onClicked: { addListener: () => {} },
    };
    chromeGlobal.tabs = {
      ...originalTabs,
      create: ({ url }: { url: string }) => void opened.push(url),
      sendMessage,
    };
    // Clear any remembered cursor URL from previous tests.
    dispatch(routes, { action: 'XCLIPPER_CTX_URL', url: null }, xSender, () => {});
    registerContextMenus();
  });

  afterEach(() => {
    chromeGlobal.contextMenus = originalContextMenus;
    chromeGlobal.tabs = originalTabs;
  });

  for (const browser of ['chrome', 'firefox'] as const) {
    const visible = (click: Click): number =>
      created.filter((item) => !item.parentId && shows[browser](item, click)).length;

    it(`shows one XClipper menu on a post or its link in ${browser}`, () => {
      expect(visible({})).toBe(1);
      expect(visible({ linkUrl: 'https://x.com/a/status/1' })).toBe(1);
      expect(visible({ linkUrl: 'https://x.com/a/status/1/photo/1', srcUrl: 'https://pbs.twimg.com/media/a.jpg' })).toBe(1);
    });

    it(`shows no menu on other links in ${browser}`, () => {
      expect(visible({ linkUrl: 'https://x.com/a' })).toBe(0);
    });

    it(`shows no menu on selected text or an unlinked image in ${browser}`, () => {
      expect(visible({ selection: true })).toBe(0);
      expect(visible({ srcUrl: 'https://pbs.twimg.com/media/a.jpg' })).toBe(0);
    });
  }

  it('gives every item a unique id', () => {
    const ids = created.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('runs the same action from either menu', () => {
    for (const id of ['xclipper-copy-single', 'xclipper-copy-single-page', 'xclipper-copy-txt-page']) {
      handleContextMenuClick(
        { menuItemId: id, linkUrl: 'https://x.com/a/status/1', pageUrl: 'https://x.com/home', editable: false },
        undefined
      );
    }
    expect(opened).toEqual([
      'https://x.com/a/status/1#xclipper=copy&xclipper_single=1',
      'https://x.com/a/status/1#xclipper=copy&xclipper_single=1',
      'https://x.com/a/status/1#xclipper=copy-txt',
    ]);
  });

  it('extracts in place when the target tweet matches the current page', () => {
    handleContextMenuClick(
      { menuItemId: 'xclipper-save-page', pageUrl: 'https://x.com/a/status/1/photo/1', editable: false },
      { id: 9 } as chrome.tabs.Tab
    );

    expect(sendMessage).toHaveBeenCalledWith(9, {
      action: 'XCLIPPER_AUTOEXTRACT',
      subAction: 'download',
      single: false,
    });
    expect(opened).toEqual([]);
  });

  it('falls back to the last context URL reported by XCLIPPER_CTX_URL', () => {
    dispatch(
      routes,
      { action: 'XCLIPPER_CTX_URL', url: 'https://x.com/bob/status/99/history' },
      xSender,
      () => {}
    );

    handleContextMenuClick(
      { menuItemId: 'xclipper-pdf-page', pageUrl: 'https://x.com/home', editable: false },
      { id: 9 } as chrome.tabs.Tab
    );

    expect(opened).toEqual(['https://x.com/bob/status/99#xclipper=pdf']);
  });
});
