// Applies localized strings to the popup DOM, driven by the active Chrome UI
// language. Called once on popup mount. Pure DOM decoration — no app state.

import type { PopupRoot } from './dom';

// Look up a localized string with an English fallback and optional `$1`, `$2`…
// positional substitutions when the locale key is absent (e.g. in tests).
export function t(key: string, fallback: string, subs?: string | string[]): string {
  const msg = subs !== undefined ? chrome.i18n.getMessage(key, subs) : chrome.i18n.getMessage(key);
  if (msg) return msg;
  if (subs === undefined) return fallback;
  const list = Array.isArray(subs) ? subs : [subs];
  return fallback.replace(/\$(\d+)/g, (match, index) => list[Number(index) - 1] ?? match);
}

export function applyI18n(root: PopupRoot = document): void {
  const doc = root instanceof Document ? root : root.ownerDocument;
  // Chrome ships a canonical locale token per active UI language; on <html> it
  // gives the popup a correct lang for a11y and font selection.
  const uiLocale = chrome.i18n.getMessage('@@ui_locale');
  if (uiLocale) {
    doc.documentElement.setAttribute('lang', uiLocale.replace(/_/g, '-'));
  }
  const bidiDir = chrome.i18n.getMessage('@@bidi_dir');
  if (bidiDir === 'rtl' || bidiDir === 'ltr') {
    doc.documentElement.setAttribute('dir', bidiDir);
  }

  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = chrome.i18n.getMessage(key) || el.textContent;
    }
  });

  root.querySelectorAll('[data-i18n-tooltip]').forEach((el) => {
    const key = el.getAttribute('data-i18n-tooltip');
    if (key) {
      el.setAttribute('data-tooltip', chrome.i18n.getMessage(key) || el.getAttribute('data-tooltip') || '');
    }
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) {
      const msg = chrome.i18n.getMessage(key);
      if (msg) el.setAttribute('placeholder', msg);
    }
  });
  root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) {
      const msg = chrome.i18n.getMessage(key);
      if (msg) el.setAttribute('aria-label', msg);
    }
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) {
      const msg = chrome.i18n.getMessage(key);
      if (msg) el.setAttribute('title', msg);
    }
  });
}
