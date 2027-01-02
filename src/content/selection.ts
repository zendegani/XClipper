// Selection mode (ADR 0002, Phase C). Toggled from the popup on any timeline:
// overlay a check mark on each tweet cell and a floating bar with the count +
// Export. Selection is keyed by permalink, so it survives X's cell
// virtualization; checks are re-painted by decorate() (called from the
// injector's mutation observer) as cells re-mount.

import { getStatusUrl, queryPostArticles } from './dom';

const SELECT_MARK_ATTR = 'data-xclipper-select';
const SELECTED_ATTR = 'data-xclipper-selected';
const ACCENT = 'rgb(14,165,233)';

export interface SelectionController {
  isActive: () => boolean;
  decorate: () => void;
  enter: () => void;
  exit: () => void;
}

function syncMark(mark: HTMLElement, selected: boolean): void {
  mark.textContent = selected ? '✓' : '';
  mark.setAttribute('aria-checked', String(selected));
  mark.style.background = selected ? ACCENT : 'rgba(15,20,25,0.55)';
  mark.style.borderColor = selected ? ACCENT : '#fff';
}

function barButton(
  label: string,
  solid: boolean,
  onClick: () => void,
  ariaLabel?: string
): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  if (ariaLabel) b.setAttribute('aria-label', ariaLabel);
  b.style.cssText = [
    'font:600 14px/1 system-ui,sans-serif',
    'padding:10px 18px',
    'border-radius:10px',
    'cursor:pointer',
    'white-space:nowrap',
    solid
      ? `background:${ACCENT};border:1px solid ${ACCENT};color:#fff`
      : 'background:transparent;border:1px solid rgba(255,255,255,0.5);color:#fff',
  ].join(';');
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

export function createSelectionController(): SelectionController {
  let selectionMode = false;
  const selectedUrls = new Set<string>();
  let selectionBar: HTMLElement | null = null;
  let selectionCountEl: HTMLElement | null = null;
  let rafId: number | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;

  function isActive(): boolean {
    return selectionMode;
  }

  function updateSelectionBar(): void {
    if (!selectionCountEl) return;
    // Lead with an instruction so it's obvious what mode this is; switch to the
    // running count once the user starts picking tweets.
    selectionCountEl.textContent =
      selectedUrls.size === 0
        ? chrome.i18n.getMessage('batch_bar_hint') || 'Tap tweets to select'
        : `${selectedUrls.size} ${chrome.i18n.getMessage('batch_bar_selected') || 'selected'}`;
  }

  function decorate(): void {
    if (!selectionMode) return;
    for (const article of queryPostArticles()) {
      const url = getStatusUrl(article);
      if (!url) continue;
      let mark = article.querySelector(`[${SELECT_MARK_ATTR}]`) as HTMLElement | null;
      if (!mark) {
        const host = article as HTMLElement;
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
        mark = document.createElement('div');
        mark.setAttribute(SELECT_MARK_ATTR, '1');
        mark.setAttribute('role', 'checkbox');
        mark.setAttribute('aria-checked', 'false');
        mark.style.cssText = [
          'position:absolute',
          'top:10px',
          'right:10px',
          'width:22px',
          'height:22px',
          'border-radius:9999px',
          'border:2px solid #fff',
          'box-shadow:0 1px 4px rgba(0,0,0,0.4)',
          'color:#fff',
          'font:700 14px/18px system-ui,sans-serif',
          'text-align:center',
          'cursor:pointer',
          'z-index:10',
          'user-select:none',
        ].join(';');
        mark.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          const fresh = getStatusUrl(article) || url;
          if (selectedUrls.has(fresh)) {
            selectedUrls.delete(fresh);
            article.removeAttribute(SELECTED_ATTR);
          } else {
            selectedUrls.add(fresh);
            article.setAttribute(SELECTED_ATTR, '1');
          }
          syncMark(mark as HTMLElement, selectedUrls.has(fresh));
          updateSelectionBar();
        });
        article.appendChild(mark);
      }
      // Cells get recycled by the virtualizer — re-sync visuals from state.
      const isSelected = selectedUrls.has(url);
      syncMark(mark, isSelected);
      if (isSelected) article.setAttribute(SELECTED_ATTR, '1');
      else article.removeAttribute(SELECTED_ATTR);
    }
  }

  function exit(): void {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (exitTimer !== null) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    selectionMode = false;
    selectedUrls.clear();
    if (typeof document !== 'undefined') {
      document.querySelectorAll(`[${SELECT_MARK_ATTR}]`).forEach((m) => m.remove());
      document.querySelectorAll(`[${SELECTED_ATTR}]`).forEach((a) => a.removeAttribute(SELECTED_ATTR));
    }
    selectionBar?.remove();
    selectionBar = null;
    selectionCountEl = null;
  }

  function enter(): void {
    if (selectionMode) return;
    selectionMode = true;

    selectionBar = document.createElement('div');
    const bar = selectionBar;
    selectionBar.style.cssText = [
      'position:fixed',
      'bottom:28px',
      'left:50%',
      // Size to content (and cap to the viewport) so the centered bar never
      // wraps to two lines — a fixed box at left:50% otherwise shrink-fits to
      // only half the viewport width.
      'width:max-content',
      'max-width:calc(100vw - 24px)',
      // Start a touch lower and transparent so the bar slides up into view
      // (revealed via requestAnimationFrame below) instead of appearing
      // silently where a scrolling user wouldn't notice it.
      'transform:translateX(-50%) translateY(16px)',
      'opacity:0',
      'transition:opacity .22s ease, transform .22s ease',
      'display:flex',
      'align-items:center',
      'gap:14px',
      'background:rgba(15,20,25,0.97)',
      'color:#fff',
      'padding:14px 20px',
      'border-radius:14px',
      // Accent ring + deep shadow so it stands clear of the timeline.
      `box-shadow:0 8px 28px rgba(0,0,0,0.45), 0 0 0 1px ${ACCENT}`,
      'z-index:2147483647',
      'font:600 15px/1.2 system-ui,sans-serif',
    ].join(';');

    selectionCountEl = document.createElement('span');
    selectionBar.appendChild(selectionCountEl);
    selectionBar.appendChild(
      barButton(chrome.i18n.getMessage('batch_bar_export') || 'Export', true, () => {
        if (selectedUrls.size === 0) return;
        try {
          chrome.runtime.sendMessage(
            { action: 'SCROLL_BATCH_START', urls: Array.from(selectedUrls), origin: 'selection' },
            (resp) => {
              void chrome.runtime.lastError;
              if (!selectionMode || selectionBar !== bar) return;
              if (resp?.success) {
                if (selectionCountEl) {
                  selectionCountEl.textContent =
                    chrome.i18n.getMessage('batch_started') || 'Batch started';
                }
                if (exitTimer !== null) clearTimeout(exitTimer);
                exitTimer = setTimeout(exit, 1200);
              } else if (selectionCountEl) {
                selectionCountEl.textContent =
                  resp?.error ||
                  chrome.i18n.getMessage('batch_start_failed') ||
                  'Could not start the batch.';
              }
            }
          );
        } catch {
          /* extension context gone */
        }
      })
    );
    selectionBar.appendChild(
      barButton('✕', false, exit, chrome.i18n.getMessage('batch_cancel') || 'Cancel')
    );
    document.body.appendChild(selectionBar);

    updateSelectionBar();
    decorate();

    // Next frame: animate from the hidden initial state into view.
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!selectionBar) return;
        selectionBar.style.opacity = '1';
        selectionBar.style.transform = 'translateX(-50%) translateY(0)';
      });
    }
  }

  return { isActive, decorate, enter, exit };
}
