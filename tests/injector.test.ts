// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initInjector, type InjectorController } from '../src/content/injector';

const chromeApi = (
  globalThis as unknown as {
    chrome: {
      runtime: Record<string, unknown>;
      storage: {
        local: Record<string, unknown>;
        onChanged: {
          addListener: (fn: unknown) => void;
          removeListener?: (fn: unknown) => void;
        };
      };
    };
  }
).chrome;

let savedSettings: Record<string, unknown> = {};
const storageListeners = new Set<(changes: Record<string, unknown>, area: string) => void>();
const onMessageAdd = vi.fn();
const sendMessage = vi.fn((_msg: unknown, cb?: () => void) => cb?.());

function setLocation(pathname: string, hash = ''): void {
  Object.defineProperty(window, 'location', {
    value: {
      ...window.location,
      pathname,
      search: '',
      hash,
      href: `https://x.com${pathname}${hash}`,
    },
    writable: true,
    configurable: true,
  });
}

function tweetHtml(handle: string, id: string, text = 'Hello world'): string {
  return `
    <article role="article">
      <div data-testid="User-Name">
        <a href="/${handle}"><span>${handle}</span></a>
        <a href="/${handle}"><span>@${handle}</span></a>
      </div>
      <a href="/${handle}/status/${id}"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
      <div data-testid="tweetText"><span>${text}</span></div>
      <div role="group" id="id__bar_${id}"></div>
    </article>
  `;
}

describe('initInjector', () => {
  let injector: InjectorController | null = null;
  let origOnMessage: unknown;
  let origSendMessage: unknown;
  let origStorageGet: unknown;
  let origOnChanged: unknown;

  beforeEach(() => {
    origOnMessage = chromeApi.runtime.onMessage;
    origSendMessage = chromeApi.runtime.sendMessage;
    origStorageGet = chromeApi.storage.local.get;
    origOnChanged = chromeApi.storage.onChanged;

    savedSettings = {};
    storageListeners.clear();
    onMessageAdd.mockClear();
    sendMessage.mockClear();

    chromeApi.runtime.onMessage = { addListener: onMessageAdd };
    chromeApi.runtime.sendMessage = sendMessage;
    chromeApi.storage.local.get = (_keys: unknown, cb: (r: Record<string, unknown>) => void) =>
      cb({ xclipper_settings: savedSettings });
    chromeApi.storage.onChanged = {
      addListener: (fn: unknown) =>
        storageListeners.add(fn as (changes: Record<string, unknown>, area: string) => void),
      removeListener: (fn: unknown) =>
        storageListeners.delete(fn as (changes: Record<string, unknown>, area: string) => void),
    };

    document.body.innerHTML = '';
    setLocation('/i/bookmarks');
  });

  afterEach(() => {
    injector?.dispose();
    injector = null;
    chromeApi.runtime.onMessage = origOnMessage;
    chromeApi.runtime.sendMessage = origSendMessage;
    chromeApi.storage.local.get = origStorageGet;
    chromeApi.storage.onChanged = origOnChanged as typeof chromeApi.storage.onChanged;
  });

  it('does not register its own chrome.runtime.onMessage listener and routes harvest & selection through handleMessage', () => {
    document.body.innerHTML = `${tweetHtml('alice', '101')}${tweetHtml('bob', '202')}`;
    injector = initInjector({ onAutoExtract: vi.fn() });

    expect(onMessageAdd).not.toHaveBeenCalled();

    const harvestResp = vi.fn();
    injector.handleMessage({ action: 'XCLIPPER_HARVEST' }, harvestResp);
    expect(harvestResp).toHaveBeenCalledWith({
      source: 'bookmarks',
      urls: ['https://x.com/alice/status/101', 'https://x.com/bob/status/202'],
    });

    // Replace viewport with only one tweet and reset harvest
    document.body.innerHTML = tweetHtml('bob', '202');
    const resetResp = vi.fn();
    injector.handleMessage({ action: 'XCLIPPER_HARVEST_RESET' }, resetResp);
    expect(resetResp).toHaveBeenCalledWith({ count: 1 });

    // Enter and exit selection mode
    const selResp = vi.fn();
    injector.handleMessage({ action: 'XCLIPPER_SELECTION', enable: true }, selResp);
    expect(selResp).toHaveBeenCalledWith({ ok: true });
    expect(document.querySelectorAll('[data-xclipper-select]')).toHaveLength(1);

    injector.handleMessage({ action: 'XCLIPPER_SELECTION', enable: false }, selResp);
    expect(document.querySelectorAll('[data-xclipper-select]')).toHaveLength(0);

    // Unknown actions do not respond
    const unknownResp = vi.fn();
    injector.handleMessage({ action: 'UNKNOWN_ACTION' }, unknownResp);
    expect(unknownResp).not.toHaveBeenCalled();
  });

  it('invokes onAutoExtract directly when clicking the inline button on the current status page without dispatching xclipper:autoextract', () => {
    savedSettings = { showInlineButton: true, inlineButtonCopies: true };
    setLocation('/alice/status/101');
    document.body.innerHTML = tweetHtml('alice', '101');

    const onAutoExtract = vi.fn();
    const legacyEventSpy = vi.fn();
    window.addEventListener('xclipper:autoextract', legacyEventSpy);
    try {
      injector = initInjector({ onAutoExtract });
      const btn = document.querySelector<HTMLElement>('[data-xclipper-injected]');
      expect(btn).not.toBeNull();

      btn!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));

      expect(onAutoExtract).toHaveBeenCalledTimes(1);
      expect(onAutoExtract).toHaveBeenCalledWith({ delivery: 'copy', single: true });
      expect(legacyEventSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('xclipper:autoextract', legacyEventSpy);
    }
  });

  it('opens a new tab with #xclipper= marker when clicking the inline button for a different tweet', () => {
    savedSettings = { showInlineButton: true, inlineButtonCopies: false };
    setLocation('/i/bookmarks');
    document.body.innerHTML = tweetHtml('alice', '101');

    const onAutoExtract = vi.fn();
    const openSpy = vi.fn();
    const origOpen = window.open;
    window.open = openSpy as typeof window.open;
    try {
      injector = initInjector({ onAutoExtract });
      const btn = document.querySelector<HTMLElement>('[data-xclipper-injected]');
      expect(btn).not.toBeNull();

      btn!.click();

      expect(onAutoExtract).not.toHaveBeenCalled();
      expect(openSpy).toHaveBeenCalledWith(
        'https://x.com/alice/status/101#xclipper=download',
        '_blank',
        'noopener'
      );
    } finally {
      window.open = origOpen;
    }
  });

  it('strips existing #xclipper= markers before appending when opening a new tab from the article top bar', () => {
    savedSettings = { showInlineButton: true, inlineButtonCopies: false };
    setLocation('/i/web/status/101', '#xclipper=copy-txt&xclipper_single=1');
    document.body.innerHTML = `
      <div>
        <div role="group"></div>
        <div data-testid="twitterArticleRichTextView">Long article</div>
      </div>
    `;

    const onAutoExtract = vi.fn();
    const openSpy = vi.fn();
    const origOpen = window.open;
    window.open = openSpy as typeof window.open;
    try {
      injector = initInjector({ onAutoExtract });
      const btn = document.querySelector<HTMLElement>('[data-xclipper-injected]');
      expect(btn).not.toBeNull();

      btn!.click();

      expect(onAutoExtract).not.toHaveBeenCalled();
      expect(openSpy).toHaveBeenCalledWith(
        'https://x.com/i/web/status/101#xclipper=download',
        '_blank',
        'noopener'
      );
    } finally {
      window.open = origOpen;
    }
  });

  it('replaces prior observer and listeners on re-init and cleans them up on dispose', () => {
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');
    try {
      setLocation('/alice/status/101');
      document.body.innerHTML = tweetHtml('alice', '101');

      const first = initInjector({ onAutoExtract: vi.fn() });
      expect(observeSpy).toHaveBeenCalledTimes(1);
      expect(storageListeners.size).toBe(1);

      // Re-initializing (as happens under vi.resetModules() in tests) must
      // dispose the first instance instead of leaking observers or listeners.
      injector = initInjector({ onAutoExtract: vi.fn() });
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(observeSpy).toHaveBeenCalledTimes(2);
      expect(storageListeners.size).toBe(1);

      // Context menu must only report once (not twice from a leaked listener)
      document.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        { action: 'XCLIPPER_CTX_URL', url: 'https://x.com/alice/status/101' },
        expect.any(Function)
      );

      // Calling dispose on an already-replaced instance is a safe no-op
      first.dispose();
      expect(disconnectSpy).toHaveBeenCalledTimes(1);

      injector.dispose();
      injector = null;
      expect(disconnectSpy).toHaveBeenCalledTimes(2);
      expect(storageListeners.size).toBe(0);

      // After dispose, contextmenu no longer fires
      sendMessage.mockClear();
      document.querySelector('article')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      disconnectSpy.mockRestore();
      observeSpy.mockRestore();
    }
  });

  it('removes injected buttons on dispose so re-initialization rebinds clicks to the new onAutoExtract callback', () => {
    savedSettings = { showInlineButton: true, inlineButtonCopies: false };
    setLocation('/alice/status/101');
    document.body.innerHTML = tweetHtml('alice', '101');

    const firstOnAutoExtract = vi.fn();
    const secondOnAutoExtract = vi.fn();

    initInjector({ onAutoExtract: firstOnAutoExtract });
    expect(document.querySelectorAll('[data-xclipper-injected]')).toHaveLength(1);

    injector = initInjector({ onAutoExtract: secondOnAutoExtract });
    const buttons = document.querySelectorAll<HTMLElement>('[data-xclipper-injected]');
    expect(buttons).toHaveLength(1);

    buttons[0].click();
    expect(firstOnAutoExtract).not.toHaveBeenCalled();
    expect(secondOnAutoExtract).toHaveBeenCalledTimes(1);
    expect(secondOnAutoExtract).toHaveBeenCalledWith({ delivery: 'download', single: false });

    injector.dispose();
    injector = null;
    expect(document.querySelectorAll('[data-xclipper-injected]')).toHaveLength(0);
  });
});
