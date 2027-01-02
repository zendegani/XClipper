// Applies localized strings to the popup DOM, driven by the active Chrome UI
// language. Called once on popup mount. Pure DOM decoration — no app state.

import type { PopupRoot } from './dom';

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
