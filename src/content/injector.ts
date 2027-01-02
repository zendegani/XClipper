// Inline tweet/article action button, timeline permalink harvester, selection
// mode wiring, and right-click fallback URL tracker. Initialized by content.ts
// inside the single x.com content bundle (issue #265).

import {
  decorateSelection,
  enterSelection,
  exitSelection,
  isSelectionActive,
} from './selection';
import { normalizeStatusUrl, pageSourceOfPath, type XPage } from '../shared/x-routes';
import { closestPostArticle, findActionBar, getStatusUrl, queryPostArticles } from './dom';
import type {
  HarvestRequest,
  HarvestResetRequest,
  HarvestResetResponse,
  SelectionRequest,
} from '../types/messages';

const BUTTON_ATTR = 'data-xclipper-injected';
const SVG_NS = 'http://www.w3.org/2000/svg';
const ACTIVE_INJECTOR = Symbol.for('xclipper.injector.dispose');

type DocumentWithInjector = Document & {
  [ACTIVE_INJECTOR]?: () => void;
};

export interface InjectorAutoExtract {
  action: 'download' | 'copy';
  single: boolean;
}

export interface InjectorOptions {
  onAutoExtract: (req: InjectorAutoExtract) => void;
}

export type InjectorMessage = HarvestRequest | HarvestResetRequest | SelectionRequest;

export interface InjectorController {
  handleMessage: (msg: InjectorMessage, sendResponse: (response: unknown) => void) => boolean;
  dispose: () => void;
}

// True until the extension is disabled/reloaded. After that, chrome.* calls
// from this orphaned content script throw "Extension context invalidated".
function extensionAlive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

function buildIcon(): SVGElement {
  // Mirrors X's own action-bar icon style: solid currentColor fill, no stroke.
  // Arrow path is X's share-icon arrow flipped vertically (download direction);
  // tray path is X's share-icon tray unchanged — it works as a "catch" tray.
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.width = '1.25em';
  svg.style.height = '1.25em';
  svg.style.display = 'block';
  svg.style.fill = 'currentColor';

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M12 16l5.7-5.7-1.41-1.42L13 12.18V2.59h-2V12.18l-3.3-3.3-1.41 1.42L12 16zM21 15l-.02 3.51c0 1.38-1.12 2.49-2.5 2.49H5.5C4.11 21 3 19.88 3 18.5V15h2v3.5c0 .28.22.5.5.5h12.98c.28 0 .5-.22.5-.5L19 15h2z'
  );
  svg.appendChild(path);

  return svg;
}

function openWithMarker(
  url: string,
  action: 'download' | 'copy',
  single: boolean
): void {
  const sep = url.includes('#') ? '&' : '#';
  const singleSuffix = single ? '&xclipper_single=1' : '';
  window.open(url + sep + 'xclipper=' + action + singleSuffix, '_blank', 'noopener');
}

function singleFromEvent(e: Event): boolean {
  const me = e as MouseEvent | KeyboardEvent;
  return me.shiftKey === true || me.altKey === true;
}

// X renders icons at different sizes and slightly different gray values
// depending on context (focused tweet vs timeline, light vs dark theme).
// Measure a sibling icon's actual rendered size and fill, and pin ours to
// match — that way the inline button looks native in every surface X uses.
function matchSiblingIcon(
  actionBar: Element,
  wrapper: HTMLElement,
  ourSvg: SVGElement | null
): void {
  if (!ourSvg) return;
  const ref = Array.from(actionBar.querySelectorAll('svg')).find(
    (s) => !s.closest(`[${BUTTON_ATTR}]`)
  );
  if (!ref) return;
  const r = ref.getBoundingClientRect();
  if (r.width > 0) {
    ourSvg.style.width = `${r.width}px`;
    ourSvg.style.height = `${r.height}px`;
  }
  const fill = getComputedStyle(ref).fill;
  if (fill && fill !== 'none') {
    // Drive both idle and hover via currentColor on the wrapper.
    wrapper.dataset.idleColor = fill;
    wrapper.style.color = fill;
  }
}

type HarvestSource = (XPage & { key: string }) | null;

function harvestSourceOfPage(): HarvestSource {
  const page = pageSourceOfPath(window.location.pathname);
  if (!page) return null;
  // Key the dedupe set per account wherever the route names one, so walking
  // from one profile (or one Likes page) to another starts a fresh set.
  return {
    ...page,
    key: page.handle ? `${page.source}:${page.handle.toLowerCase()}` : page.source,
  };
}

export function initInjector({ onAutoExtract }: InjectorOptions): InjectorController {
  // Replace any prior instance on the same document so re-imports under
  // vi.resetModules() (or extension reloads) do not leak observers/listeners.
  if (typeof document !== 'undefined') {
    (document as DocumentWithInjector)[ACTIVE_INJECTOR]?.();
  }

  let disposed = false;
  let decorated = new WeakSet<Element>();
  let articleTopBarDecorated = new WeakSet<Element>();

  let inlineButtonCopies = false;
  let showInlineButton = false;
  let includeReposts = false; // profile batch: keep reposts too (default off)

  let scanScheduled = false;
  let rafId: number | null = null;
  let observer: MutationObserver | null = null;

  const harvested = new Set<string>();
  let harvestKey = '';

  function removeAllInjectedButtons(): void {
    document.querySelectorAll(`[${BUTTON_ATTR}]`).forEach((btn) => {
      // The button is wrapped in a flex container that we appended to the action bar.
      (btn.parentElement || btn).remove();
    });
    decorated = new WeakSet<Element>();
    articleTopBarDecorated = new WeakSet<Element>();
  }

  function inlineButtonLabels(): { aria: string; title: string } {
    const msg = (key: string, fallback: string): string => {
      try {
        return chrome.i18n?.getMessage(key) || fallback;
      } catch {
        return fallback;
      }
    };
    if (inlineButtonCopies) {
      return {
        aria: msg('inline_btn_copy_aria', 'Copy as Markdown (XClipper)'),
        title: msg('inline_btn_copy_title', 'Copy as Markdown (XClipper)\nShift/Alt-click: just this post'),
      };
    }
    return {
      aria: msg('inline_btn_download_aria', 'Download as Markdown (XClipper)'),
      title: msg('inline_btn_download_title', 'Download as Markdown (XClipper)\nShift/Alt-click: just this post'),
    };
  }

  function syncInjectedButtonLabels(): void {
    const { aria, title } = inlineButtonLabels();
    document.querySelectorAll(`[${BUTTON_ATTR}]`).forEach((btn) => {
      btn.setAttribute('aria-label', aria);
      (btn as HTMLElement).title = title;
    });
  }

  // If the target tweet is the current page, extract in place rather than
  // opening a duplicate tab. Otherwise fall through to the new-tab flow.
  function triggerExtract(
    url: string,
    action: 'download' | 'copy',
    single: boolean
  ): void {
    const target = normalizeStatusUrl(url);
    const page = normalizeStatusUrl(window.location.href);
    if (target && page && target === page) {
      onAutoExtract({ action, single });
      return;
    }
    openWithMarker(url, action, single);
  }

  function makeButton(onClick: (e: Event) => void): HTMLElement {
    const wrapper = document.createElement('div');
    const { aria, title } = inlineButtonLabels();
    wrapper.setAttribute(BUTTON_ATTR, '1');
    wrapper.setAttribute('role', 'button');
    wrapper.setAttribute('tabindex', '0');
    wrapper.setAttribute('aria-label', aria);
    wrapper.title = title;
    wrapper.style.cssText = [
      'display:inline-flex',
      'align-items:center',
      'justify-content:center',
      'cursor:pointer',
      'color:rgb(113,118,123)',
      'padding:8px',
      'border-radius:9999px',
      'transition:background-color 0.15s,color 0.15s',
      'user-select:none',
    ].join(';');
    wrapper.appendChild(buildIcon());

    wrapper.addEventListener('mouseenter', () => {
      wrapper.style.backgroundColor = 'rgba(29,155,240,0.1)';
      wrapper.style.color = 'rgb(29,155,240)';
    });
    wrapper.addEventListener('mouseleave', () => {
      wrapper.style.backgroundColor = '';
      // Restore the per-context color measured from X's sibling icon, falling
      // back to the timeline gray if measurement hasn't happened yet.
      wrapper.style.color = wrapper.dataset.idleColor || 'rgb(113,118,123)';
    });

    const handler = (e: Event) => {
      e.stopPropagation();
      e.preventDefault();
      onClick(e);
    };
    wrapper.addEventListener('click', handler);
    wrapper.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') handler(e);
    });

    return wrapper;
  }

  function decorateArticleActionBar(article: Element): void {
    if (decorated.has(article)) return;

    const actionBar = findActionBar(article);
    if (!actionBar) return;
    if (actionBar.querySelector(`[${BUTTON_ATTR}]`)) {
      decorated.add(article);
      return;
    }

    const url = getStatusUrl(article);
    if (!url) return;

    const btn = makeButton((e) => {
      const fresh = getStatusUrl(article) || url;
      triggerExtract(
        fresh,
        inlineButtonCopies ? 'copy' : 'download',
        singleFromEvent(e)
      );
    });
    const container = document.createElement('div');
    container.style.cssText = 'display:flex;align-items:center;';
    container.appendChild(btn);
    actionBar.appendChild(container);

    matchSiblingIcon(actionBar, btn, btn.querySelector('svg'));

    decorated.add(article);
  }

  // On article (long-form) pages, X renders a top action bar above the content.
  // Inject the same button there so users don't have to scroll past long articles.
  function decorateArticleTopBar(): void {
    if (!window.location.pathname.includes('/status/')) return;
    const articleBody =
      document.querySelector('[data-testid="twitterArticleRichTextView"]') ||
      document.querySelector('[data-testid="twitter-article-title"]') ||
      document.querySelector('[data-article-part="body"]') ||
      document.querySelector('[data-article-part="title"]');
    if (!articleBody) return;

    let candidate: Element | null = null;
    let cursor: Element | null = articleBody;
    for (let i = 0; cursor && i < 8; i++) {
      const groups = cursor.parentElement?.querySelectorAll('div[role="group"]');
      if (groups && groups.length) {
        const bar = Array.from(groups).find(
          (g) => (g.getAttribute('aria-label') || '').trim().toLowerCase() !== 'video'
        );
        if (bar) {
          candidate = bar;
          break;
        }
      }
      cursor = cursor.parentElement;
    }
    if (!candidate) return;
    if (articleTopBarDecorated.has(candidate)) return;
    if (candidate.querySelector(`[${BUTTON_ATTR}]`)) {
      articleTopBarDecorated.add(candidate);
      return;
    }

    const btn = makeButton((e) =>
      triggerExtract(
        window.location.href,
        inlineButtonCopies ? 'copy' : 'download',
        singleFromEvent(e)
      )
    );
    const container = document.createElement('div');
    container.style.cssText = 'display:flex;align-items:center;';
    container.appendChild(btn);
    candidate.appendChild(container);
    matchSiblingIcon(candidate, btn, btn.querySelector('svg'));
    articleTopBarDecorated.add(candidate);
  }

  function scan(): void {
    if (!showInlineButton || typeof document === 'undefined') return;
    const articles = queryPostArticles();
    articles.forEach(decorateArticleActionBar);
    decorateArticleTopBar();
  }

  // ─── Timeline harvester (ADR 0002, Phases B–C) ───────────────────────
  // X virtualizes timelines — cells scrolled past are detached from the DOM —
  // so "what's in the DOM" is not "what the user has loaded". Accumulate
  // permalinks as cells pass through, in encounter order (top first); the
  // popup asks for the set when starting a batch export. Sources: the
  // bookmarks page, profile pages (the Posts tab and, when Include reposts is
  // on, the Reposts tab), and the Likes page (which keeps every author, since
  // likes are of other people's posts). The set resets
  // when the source changes, so a later visit doesn't export items removed
  // meanwhile.

  function harvestTimeline(): HarvestSource {
    if (typeof document === 'undefined') return null;
    const source = harvestSourceOfPage();
    if (!source) {
      if (harvestKey) {
        harvested.clear();
        harvestKey = '';
      }
      return null;
    }
    if (source.key !== harvestKey) {
      harvested.clear();
      harvestKey = source.key;
    }
    for (const article of queryPostArticles()) {
      const url = getStatusUrl(article);
      if (!url) continue;
      if (source.source === 'profile' && source.handle && !includeReposts) {
        // Repost cells link to the original author's permalink — skip them so
        // a profile export contains the profile owner's own posts.
        const author = url.match(/x\.com\/([^/]+)\/status\//)?.[1] || '';
        if (author.toLowerCase() !== source.handle.toLowerCase()) continue;
      }
      harvested.add(url);
    }
    return source;
  }

  function loadInlineMode(): void {
    if (disposed || !extensionAlive()) return;
    try {
      chrome.storage?.local?.get('xclipper_settings', (result) => {
        if (disposed || chrome.runtime.lastError) return;
        const s = (result['xclipper_settings'] || {}) as {
          inlineButtonCopies?: boolean;
          showInlineButton?: boolean;
          includeReposts?: boolean;
        };
        includeReposts = s.includeReposts === true;
        const prevCopies = inlineButtonCopies;
        inlineButtonCopies = s.inlineButtonCopies === true;
        const wasShown = showInlineButton;
        showInlineButton = s.showInlineButton === true; // default false in v2.0.0
        if (wasShown && !showInlineButton) {
          removeAllInjectedButtons();
        } else if (!wasShown && showInlineButton) {
          scan();
        } else if (showInlineButton && prevCopies !== inlineButtonCopies) {
          syncInjectedButtonLabels();
        }
      });
    } catch {
      /* extension context gone */
    }
  }

  const onStorageChanged = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string
  ): void => {
    if (disposed || area !== 'local' || !changes['xclipper_settings']) return;
    loadInlineMode();
  };

  // ─── Right-click tracking ────────────────────────────────────────────
  // On context menu open, find the closest tweet article and tell the background
  // service worker its permalink. The background uses this as the fallback URL
  // when the user picks the menu item over an area that isn't a status link.

  const onContextMenu = (e: Event): void => {
    if (disposed || !extensionAlive()) return;
    const target = e.target as Element | null;
    const article = closestPostArticle(target);
    let url: string | null = null;
    if (article) {
      url = getStatusUrl(article);
    } else if (window.location.pathname.includes('/status/')) {
      // On a permalink page where no article is under the cursor, fall back to
      // the page URL itself.
      url = window.location.href;
    }
    try {
      chrome.runtime.sendMessage({ action: 'XCLIPPER_CTX_URL', url }, () => {
        // Read lastError to suppress "Unchecked runtime.lastError" log when the
        // background hasn't registered the listener yet or context is gone.
        void chrome.runtime.lastError;
      });
    } catch {
      /* extension context gone */
    }
  };

  function handleMessage(
    msg: InjectorMessage,
    sendResponse: (response: unknown) => void
  ): boolean {
    if (msg.action === 'XCLIPPER_HARVEST') {
      const source = harvestTimeline(); // catch cells rendered since the last mutation
      sendResponse({
        source: source ? source.source : null,
        ...(source?.source === 'profile' ? { handle: source.handle } : {}),
        urls: Array.from(harvested),
      });
      return true;
    }
    if (msg.action === 'XCLIPPER_HARVEST_RESET') {
      // Drop everything gathered so far, then re-seed from the current viewport
      // so the collection restarts at wherever the user has scrolled to.
      harvested.clear();
      harvestTimeline();
      const resp: HarvestResetResponse = { count: harvested.size };
      sendResponse(resp);
      return true;
    }
    if (msg.action === 'XCLIPPER_SELECTION') {
      if (msg.enable) enterSelection();
      else exitSelection();
      sendResponse({ ok: true });
      return true;
    }
    return false;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    observer = null;
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
    }
    scanScheduled = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('contextmenu', onContextMenu, true);
      const doc = document as DocumentWithInjector;
      if (doc[ACTIVE_INJECTOR] === dispose) {
        delete doc[ACTIVE_INJECTOR];
      }
    }
    try {
      chrome.storage?.onChanged?.removeListener?.(onStorageChanged);
    } catch {
      /* extension context gone */
    }
    if (isSelectionActive()) exitSelection();
  }

  if (typeof document !== 'undefined') {
    (document as DocumentWithInjector)[ACTIVE_INJECTOR] = dispose;
  }

  loadInlineMode();
  try {
    chrome.storage?.onChanged?.addListener(onStorageChanged);
  } catch {
    /* extension context gone */
  }

  const hasDom = typeof document !== 'undefined' && document.body !== null;
  if (hasDom && typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      if (disposed) return;
      if (!extensionAlive()) {
        dispose();
        return;
      }
      // Skip scheduling a frame when no injector feature has work to do on
      // the current page (e.g., status pages with inline button off, or tests).
      if (
        !showInlineButton &&
        !isSelectionActive() &&
        !harvestKey &&
        harvestSourceOfPage() === null
      ) {
        return;
      }
      if (scanScheduled) return;
      scanScheduled = true;
      const run = () => {
        scanScheduled = false;
        rafId = null;
        if (disposed || !extensionAlive() || typeof document === 'undefined') return;
        scan();
        harvestTimeline();
        decorateSelection();
      };
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(run);
      } else {
        run();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (hasDom) {
    scan();
    harvestTimeline();
    document.addEventListener('contextmenu', onContextMenu, true);
  }

  return { handleMessage, dispose };
}
