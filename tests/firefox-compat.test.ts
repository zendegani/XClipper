// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractBalanced, readPopupTsFiles } from './ts-scan';
import {
  disposePopupHarnesses,
  mountPopupHarness,
  type PopupHarness,
  type PopupHarnessOptions,
} from './helpers/popup-harness';

// Firefox is stricter than Chrome in two places Auto Full/Auto Fast depend on:
// permissions.request() is only honoured while the click is being dispatched
// (not from an async callback), and webRequest has no 'extraHeaders' option.

type Chrome = Record<string, Record<string, unknown>>;
const chromeGlobal = (globalThis as unknown as { chrome: Chrome }).chrome;
const original = {
  ...chromeGlobal,
  storage: { ...chromeGlobal.storage },
  tabs: { ...chromeGlobal.tabs },
  downloads: { ...chromeGlobal.downloads },
};
afterEach(() => {
  disposePopupHarnesses();
  delete chromeGlobal.webRequest;
  chromeGlobal.storage = original.storage;
  chromeGlobal.tabs = original.tabs;
});

describe('popup permission requests under Firefox rules', () => {
  function bootFirefoxPopup(opts: PopupHarnessOptions = {}): Promise<PopupHarness> {
    return mountPopupHarness({
      activeTabId: 7,
      activeTabUrl: 'https://x.com/a/status/1',
      permissionsGranted: false,
      permissionUserAllows: true,
      permissionsAsync: true,
      enforceUserGesture: true,
      popupClosesOnPrompt: false,
      storageLocal: { lastExportMode: 'batch', batchTab: 'bookmarks', ...(opts.storageLocal ?? {}) },
      ...opts,
    });
  }

  const selectedEngine = (root: ParentNode): string =>
    (root.querySelector('#batch-engine') as HTMLSelectElement).value;

  it('shows inline pre-permission consent and selects Auto Full synchronously when Allow & continue is clicked', async () => {
    const { root, storageLocal, clickWithGesture, selectWithGesture } = await bootFirefoxPopup();
    selectWithGesture(root.querySelector<HTMLSelectElement>('#batch-engine')!, 'autoFull');
    // Consent card appears first; permission is not requested until Allow & continue.
    expect(root.querySelector('#batch-permission-card')!.classList.contains('hidden')).toBe(false);
    expect(storageLocal.batchMode).toBe('scroll');

    clickWithGesture(root.querySelector<HTMLElement>('#btn-permission-allow')!);
    await vi.waitFor(() =>
      expect(root.querySelector('#batch-permission-card')!.classList.contains('hidden')).toBe(true)
    );
    expect(selectedEngine(root)).toBe('autoFull');
    expect(storageLocal.batchMode).toBe('autoFull');
  });

  it('falls back to Scroll when the user declines', async () => {
    const { root, storageLocal, clickWithGesture, selectWithGesture } = await bootFirefoxPopup({
      permissionUserAllows: false,
    });
    selectWithGesture(root.querySelector<HTMLSelectElement>('#batch-engine')!, 'autoFast');
    clickWithGesture(root.querySelector<HTMLElement>('#btn-permission-allow')!);
    await vi.waitFor(() => expect(storageLocal.batchMode).toBe('scroll'));
    expect(selectedEngine(root)).toBe('scroll');
  });

  it('keeps the choice when the prompt closes the popup before it answers', async () => {
    const { root, storageLocal, clickWithGesture, selectWithGesture } = await bootFirefoxPopup({
      popupClosesOnPrompt: true,
    });
    selectWithGesture(root.querySelector<HTMLSelectElement>('#batch-engine')!, 'autoFull');
    clickWithGesture(root.querySelector<HTMLElement>('#btn-permission-allow')!);
    expect(storageLocal.batchMode).toBe('autoFull');
  });

  it.each([
    ['legacy manual value', { batchMode: 'manual' }, true, 'scroll'],
    ['legacy auto value with permission', { batchMode: 'auto' }, true, 'autoFull'],
    ['legacy super value with permission', { batchMode: 'super' }, true, 'autoFast'],
    ['legacy fastBatchMode flag with permission', { fastBatchMode: true }, true, 'autoFull'],
    [
      'legacy fastBatchMode + fastSuperMode flags with permission',
      { fastBatchMode: true, fastSuperMode: true },
      true,
      'autoFast',
    ],
    ['legacy super value when permission revoked', { batchMode: 'super' }, false, 'scroll'],
    ['prototype key in batchMode falls back safely', { batchMode: 'toString' }, true, 'scroll'],
  ])('migrates %s on read', async (_label, initial, granted, expectedEngine) => {
    const { root, storageLocal } = await bootFirefoxPopup({
      permissionsGranted: granted,
      storageLocal: { lastExportMode: 'batch', batchTab: 'bookmarks', ...initial },
    });
    await vi.waitFor(() => expect(storageLocal.batchMode).toBe(expectedEngine));
    expect(selectedEngine(root)).toBe(expectedEngine);
  });

  it('shows inline consent for Single Media, requests synchronously on Allow & continue, and never reloads silently', async () => {
    const { root, tabsReload, clickWithGesture } = await bootFirefoxPopup();

    root.querySelector<HTMLElement>('#btn-save-local-media')!.click();
    expect(
      root.querySelector('#single-media-permission-card')!.classList.contains('hidden')
    ).toBe(false);
    expect(tabsReload).not.toHaveBeenCalled();

    // Request runs synchronously inside Allow & continue click (Firefox user-gesture rule)
    clickWithGesture(root.querySelector<HTMLElement>('#btn-single-media-allow')!);
    await vi.waitFor(() =>
      expect(
        root.querySelector('#single-media-reload-card')!.classList.contains('hidden')
      ).toBe(false)
    );
    expect(root.querySelector('#btn-save-local-media')!.getAttribute('aria-pressed')).toBe('true');
    // No silent reload on permission grant
    expect(tabsReload).not.toHaveBeenCalled();

    // Explicit click on Reload post reloads the active tab
    root.querySelector<HTMLElement>('#btn-single-media-reload')!.click();
    await vi.waitFor(() => expect(tabsReload).toHaveBeenCalledWith(7));
  });

  it('keeps Single Media off when user declines permission under Firefox rules', async () => {
    const { root, tabsReload, clickWithGesture } = await bootFirefoxPopup({
      permissionUserAllows: false,
    });

    root.querySelector<HTMLElement>('#btn-save-local-media')!.click();
    clickWithGesture(root.querySelector<HTMLElement>('#btn-single-media-allow')!);
    await vi.waitFor(() =>
      expect(
        root.querySelector('#single-media-permission-card')!.classList.contains('hidden')
      ).toBe(true)
    );
    expect(root.querySelector('#btn-save-local-media')!.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('#single-media-reload-card')!.classList.contains('hidden')).toBe(true);
    expect(tabsReload).not.toHaveBeenCalled();
  });

  it('keeps Single Media persisted if Firefox closes the popup when showing the permission prompt', async () => {
    const { root, storageLocal, tabsReload, clickWithGesture } = await bootFirefoxPopup({
      popupClosesOnPrompt: true,
    });

    root.querySelector<HTMLElement>('#btn-save-local-media')!.click();
    clickWithGesture(root.querySelector<HTMLElement>('#btn-single-media-allow')!);
    expect(storageLocal.xclipper_settings).toMatchObject({ downloadImages: true, saveVideos: true });
    expect(tabsReload).not.toHaveBeenCalled();
  });

  it('does not show consent or reload the post when video access was already granted', async () => {
    const { root, tabsReload } = await bootFirefoxPopup({ permissionsGranted: true });
    root.querySelector<HTMLElement>('#btn-save-local-media')!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(
      root.querySelector('#single-media-permission-card')!.classList.contains('hidden')
    ).toBe(true);
    expect(root.querySelector('#single-media-reload-card')!.classList.contains('hidden')).toBe(true);
    expect(root.querySelector('#btn-save-local-media')!.getAttribute('aria-pressed')).toBe('true');
    expect(tabsReload).not.toHaveBeenCalled();
  });

  it('shows inline consent for Batch Save locally -> Media and requests synchronously on Allow & continue', async () => {
    const { root, storageLocal, clickWithGesture } = await bootFirefoxPopup();

    // Selecting Media in Batch #save-local shows consent card first without requesting permission
    const saveLocal = root.querySelector<HTMLSelectElement>('#save-local')!;
    saveLocal.value = 'media';
    saveLocal.dispatchEvent(new Event('change'));
    expect(
      root.querySelector('#batch-media-permission-card')!.classList.contains('hidden')
    ).toBe(false);
    expect(saveLocal.value).toBe('off');

    // Request runs synchronously inside Allow & continue click (Firefox user-gesture rule)
    clickWithGesture(root.querySelector<HTMLElement>('#btn-batch-media-allow')!);
    await vi.waitFor(() =>
      expect(
        root.querySelector('#batch-media-permission-card')!.classList.contains('hidden')
      ).toBe(true)
    );
    expect(saveLocal.value).toBe('media');
    expect(storageLocal.xclipper_settings).toMatchObject({ downloadImages: true, saveVideos: true });
  });

  it('reverts Batch Save locally to previous value when user declines Media permission under Firefox rules', async () => {
    const { root, storageLocal, clickWithGesture } = await bootFirefoxPopup({
      permissionUserAllows: false,
      storageLocal: {
        lastExportMode: 'batch',
        batchTab: 'bookmarks',
        xclipper_settings: { downloadImages: true, saveVideos: false },
      },
    });

    const saveLocal = root.querySelector<HTMLSelectElement>('#save-local')!;
    expect(saveLocal.value).toBe('images');

    saveLocal.value = 'media';
    saveLocal.dispatchEvent(new Event('change'));
    expect(saveLocal.value).toBe('images');
    expect(
      root.querySelector('#batch-media-permission-card')!.classList.contains('hidden')
    ).toBe(false);

    clickWithGesture(root.querySelector<HTMLElement>('#btn-batch-media-allow')!);
    await vi.waitFor(() =>
      expect(
        root.querySelector('#batch-media-permission-card')!.classList.contains('hidden')
      ).toBe(true)
    );
    expect(saveLocal.value).toBe('images');
    expect(storageLocal.xclipper_settings).toMatchObject({ downloadImages: true, saveVideos: false });
  });

  it('persists Batch Save locally -> Media optimistically if Firefox closes popup during permission prompt', async () => {
    const { root, storageLocal, clickWithGesture } = await bootFirefoxPopup({
      popupClosesOnPrompt: true,
    });

    const saveLocal = root.querySelector<HTMLSelectElement>('#save-local')!;
    saveLocal.value = 'media';
    saveLocal.dispatchEvent(new Event('change'));
    clickWithGesture(root.querySelector<HTMLElement>('#btn-batch-media-allow')!);

    expect(storageLocal.xclipper_settings).toMatchObject({ downloadImages: true, saveVideos: true });
    expect(saveLocal.value).toBe('media');
  });

  it('syncs chrome.permissions.onRemoved across #batch-engine, #save-local, and #save-local-single', async () => {
    const {
      root,
      storageLocal,
      permissionsRequest,
      permissionsRemovedListeners,
      setPermissionsGranted,
      selectWithGesture,
    } = await bootFirefoxPopup({
      permissionsGranted: true,
      storageLocal: { lastExportMode: 'batch', batchTab: 'bookmarks', batchMode: 'autoFull' },
    });
    await vi.waitFor(() => expect(selectedEngine(root)).toBe('autoFull'));
    expect(permissionsRemovedListeners.size).toBeGreaterThan(0);

    // Revoke X_ACCESS_PERMISSION externally while the popup stays open
    setPermissionsGranted(false);

    // 1. #batch-engine falls back to Scroll and requires inline consent on re-select
    await vi.waitFor(() => expect(selectedEngine(root)).toBe('scroll'));
    expect(storageLocal.batchMode).toBe('scroll');
    selectWithGesture(root.querySelector<HTMLSelectElement>('#batch-engine')!, 'autoFull');
    expect(root.querySelector('#batch-permission-card')!.classList.contains('hidden')).toBe(false);

    // 2. #save-local -> Media requires inline consent instead of using stale cached access
    const saveLocal = root.querySelector<HTMLSelectElement>('#save-local')!;
    saveLocal.value = 'media';
    saveLocal.dispatchEvent(new Event('change'));
    expect(saveLocal.value).toBe('off');
    expect(
      root.querySelector('#batch-media-permission-card')!.classList.contains('hidden')
    ).toBe(false);

    // 3. #save-local-single -> Media also reflects revoked access and shows inline consent
    const singleMediaBtn = root.querySelector<HTMLElement>('#btn-save-local-media')!;
    singleMediaBtn.click();
    expect(singleMediaBtn.getAttribute('aria-pressed')).toBe('false');
    expect(
      root.querySelector('#single-media-permission-card')!.classList.contains('hidden')
    ).toBe(false);

    // None of the three controls called chrome.permissions.request() outside Allow & continue
    expect(permissionsRequest).not.toHaveBeenCalled();
  });
});

describe('popup permission and X-access cache static contract', () => {
  function extractSyncListenerBody(code: string, targetIdent: string, eventName: string): string | null {
    const re = new RegExp(
      `\\b${targetIdent}\\?\\.addEventListener\\(\\s*['"]${eventName}['"]\\s*,\\s*(async\\s+)?\\([^)]*\\)\\s*=>\\s*\\{`
    );
    const m = re.exec(code);
    if (!m || m[1]) return null; // absent or async
    return extractBalanced(code, m.index + m[0].length - 1, '{', '}');
  }

  function assertSyncBeforeRequest(body: string | null): void {
    expect(body).not.toBeNull();
    const reqIdx = body!.search(/chrome\.permissions\??\.request\s*\(\s*X_ACCESS_PERMISSION\b/);
    expect(reqIdx).toBeGreaterThanOrEqual(0);
    const prefix = body!.slice(0, reqIdx);
    // No async/await or nested callback (e.g. storage.get / .then / setTimeout) may precede permissions.request
    expect(prefix).not.toMatch(/\bawait\b|=>|\bfunction\b|\.then\s*\(/);
  }

  it('restricts chrome.permissions.request( in src/popup/ to explicit direct-click consent helpers', () => {
    const files = readPopupTsFiles();
    const requestSites: string[] = [];
    for (const [file, code] of files) {
      for (const _ of code.matchAll(/chrome\.permissions\??\.request\s*\(/g)) {
        requestSites.push(file);
      }
    }

    expect(requestSites).toEqual(['batch-engine-ui.ts', 'settings-form.ts']);

    const engineBody = extractSyncListenerBody(files.get('batch-engine-ui.ts')!, 'btnPermissionAllow', 'click');
    assertSyncBeforeRequest(engineBody);

    const settingsCode = files.get('settings-form.ts')!;
    const helperMatch = /const\s+requestMediaPermission\s*=\s*(async\s+)?\([\s\S]*?\)\s*:\s*void\s*=>\s*\{/.exec(
      settingsCode
    );
    expect(helperMatch).not.toBeNull();
    expect(helperMatch![1]).toBeUndefined();
    const helperBody = extractBalanced(
      settingsCode,
      helperMatch!.index + helperMatch![0].length - 1,
      '{',
      '}'
    );
    assertSyncBeforeRequest(helperBody);

    const helperCalls = [...settingsCode.matchAll(/\brequestMediaPermission\s*\(/g)];
    expect(helperCalls).toHaveLength(2);
    for (const target of ['btnBatchMediaAllow', 'btnSingleMediaAllow']) {
      const clickBody = extractSyncListenerBody(settingsCode, target, 'click');
      expect(clickBody).not.toBeNull();
      const callIdx = clickBody!.search(/\brequestMediaPermission\s*\(/);
      expect(callIdx).toBeGreaterThanOrEqual(0);
      expect(clickBody!.slice(0, callIdx)).not.toMatch(/\bawait\b|=>|\bfunction\b|\.then\s*\(/);
    }
  });

  it('restricts chrome.permissions.contains(X_ACCESS_PERMISSION in src/popup/ to x-access-cache.ts', () => {
    const files = readPopupTsFiles();
    const containsFiles: string[] = [];
    for (const [file, code] of files) {
      if (/chrome\.permissions\??\.contains\s*\(\s*X_ACCESS_PERMISSION\b/.test(code)) {
        containsFiles.push(file);
      }
    }

    expect(containsFiles).toEqual(['x-access-cache.ts']);

    const cacheCode = files.get('x-access-cache.ts')!;
    expect(cacheCode).toMatch(/chrome\.permissions\?\.onAdded\?\.addListener\(/);
    expect(cacheCode).toMatch(/chrome\.permissions\?\.onRemoved\?\.addListener\(/);
  });
});

describe('file downloads', () => {
  type Change = (d: { id: number; state: { current: string } }) => void;
  let urls: string[];
  let refuseDataUrls: boolean;
  let changeListeners: Set<Change>;
  let revoked: string[];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    urls = [];
    revoked = [];
    refuseDataUrls = false;
    changeListeners = new Set();
    chromeGlobal.downloads = {
      // Firefox throws on a refused URL; Chrome would set lastError instead.
      download: (opts: { url: string }, cb: (id: number) => void) => {
        if (refuseDataUrls && opts.url.startsWith('data:')) throw new Error(`Access denied for URL ${opts.url}`);
        urls.push(opts.url);
        cb(urls.length);
        queueMicrotask(() => changeListeners.forEach((l) => l({ id: urls.length, state: { current: 'complete' } })));
      },
      onChanged: {
        addListener: (fn: Change) => changeListeners.add(fn),
        removeListener: (fn: Change) => changeListeners.delete(fn),
      },
    };
  });
  afterEach(() => {
    chromeGlobal.downloads = original.downloads;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  function actLikeFirefox(): void {
    refuseDataUrls = true;
    let n = 0;
    URL.createObjectURL = () => `blob:moz-extension://uuid/${++n}`;
    URL.revokeObjectURL = (u: string) => void revoked.push(u);
  }

  it('hands Firefox a blob: URL with the same bytes and frees it once written', async () => {
    actLikeFirefox();
    let blob: Blob | undefined;
    URL.createObjectURL = (b: Blob) => {
      blob = b;
      return 'blob:moz-extension://uuid/1';
    };
    const { downloadData } = await import('../src/background/batch-sink');
    await downloadData('XClipper', 'post.md', '# héllo', 'text/markdown');
    expect(urls).toEqual(['blob:moz-extension://uuid/1']);
    expect(await blob!.text()).toBe('# héllo');
    expect(revoked).toEqual(['blob:moz-extension://uuid/1']);
  });

  it('keeps data: URLs where there is no URL.createObjectURL (Chrome service worker)', async () => {
    // @ts-expect-error -- absent in a Chrome MV3 service worker
    URL.createObjectURL = undefined;
    const { downloadData } = await import('../src/background/batch-sink');
    await downloadData('XClipper', 'post.md', '# hi', 'text/markdown');
    expect(urls).toEqual(['data:text/markdown;charset=utf-8,%23%20hi']);
  });

  it('does not hang a batch when the browser throws on a download', async () => {
    refuseDataUrls = true;
    // @ts-expect-error -- no blob fallback, so the data: URL reaches the throwing mock
    URL.createObjectURL = undefined;
    const { downloadData } = await import('../src/background/batch-sink');
    const writes = Array.from({ length: 10 }, (_, i) => downloadData('XClipper', `${i}.md`, 'x', 'text/markdown'));
    await expect(Promise.all(writes)).resolves.toBeDefined();
  });
});

describe('X GraphQL client capture', () => {
  let addListener: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    addListener = vi.fn();
  });

  it('omits extraHeaders where the browser has no such option (Firefox)', async () => {
    chromeGlobal.webRequest = { onBeforeSendHeaders: { addListener } };
    const { createXGraphqlClient } = await import('../src/background/x-graphql-client');
    createXGraphqlClient().init();
    expect(addListener.mock.calls[0][2]).toEqual(['requestHeaders']);
  });

  it('asks for extraHeaders where the browser supports it (Chrome)', async () => {
    chromeGlobal.webRequest = {
      onBeforeSendHeaders: { addListener },
      OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
    };
    const { createXGraphqlClient } = await import('../src/background/x-graphql-client');
    createXGraphqlClient().init();
    expect(addListener.mock.calls[0][2]).toEqual(['requestHeaders', 'extraHeaders']);
  });
});
