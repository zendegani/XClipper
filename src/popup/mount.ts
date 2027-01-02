// Root-mounted popup lifecycle. Wires all feature controllers onto a resolved
// PopupDom backed by a single AbortController so dispose() tears down every
// DOM, window, document, and chrome.* listener, port, and timer cleanly.

import { applyI18n } from './i18n';
import { queryPopupDom, type PopupRoot } from './dom';
import { createXAccessCache } from './x-access-cache';
import { createBatchEngineUi } from './batch-engine-ui';
import { createSettingsForm } from './settings-form';
import { createActions } from './actions';
import { createExportMode } from './export-mode';
import { createBatchUi } from './batch-ui';
import { initReviewBanner } from './review-banner';
import {
  CHROME_STORE_SUPPORT_URL,
  getStoreReviewUrl,
  isFirefoxRuntime,
} from '../shared/review-prompt';

export interface MountedPopup {
  dispose: () => void;
}

export function mountPopup(root: PopupRoot = document): MountedPopup {
  const controller = new AbortController();
  const { signal } = controller;
  const dom = queryPopupDom(root);

  // ─── Header version badges & browser-aware store link ─────────────
  const versionText = `v${chrome.runtime.getManifest().version}`;
  for (const el of [dom.headerVersion, dom.settingsVersion]) {
    if (el) el.textContent = versionText;
  }

  if (dom.linkSupport) {
    dom.linkSupport.href = CHROME_STORE_SUPPORT_URL;
    dom.linkSupport.classList.toggle('hidden', isFirefoxRuntime());
  }

  if (dom.linkStore) {
    dom.linkStore.href = getStoreReviewUrl();
  }

  // ─── Initialize i18n ──────────────────────────────────────────────
  applyI18n(root);

  // ─── Feature controllers ──────────────────────────────────────────
  const xAccess = createXAccessCache(signal);
  const batchEngine = createBatchEngineUi(dom, xAccess, signal);
  const settingsForm = createSettingsForm(dom, xAccess, batchEngine, signal);
  const actions = createActions(dom, settingsForm, signal);
  const exportMode = createExportMode(dom, { settingsForm, batchEngine, actions }, signal);
  const batchUi = createBatchUi(dom, { exportMode, settingsForm, batchEngine }, signal);

  // ─── View switching: main ↔ settings ──────────────────────────────
  function openSettings(): void {
    batchUi.dismissBatchResetConfirm(false);
    settingsForm.dismissBatchMediaConsent(false);
    batchEngine.collapseBatchOptions(false);
    actions.closeFormatMenu(false);
    settingsForm.dismissSingleMediaConsent(false);
    dom.viewMain?.classList.add('hidden');
    dom.headerMainBar?.classList.add('hidden');
    dom.viewSettings?.classList.remove('hidden');
    dom.headerSettingsBar?.classList.remove('hidden');
    dom.btnBack?.focus();
  }

  function closeSettings(): void {
    settingsForm.dismissSettingsResetConfirm(false);
    dom.viewSettings?.classList.add('hidden');
    dom.headerSettingsBar?.classList.add('hidden');
    dom.viewMain?.classList.remove('hidden');
    dom.headerMainBar?.classList.remove('hidden');
    dom.btnSettings?.focus();
  }

  dom.btnSettings?.addEventListener('click', openSettings, { signal });
  dom.btnBack?.addEventListener('click', closeSettings, { signal });
  dom.doc.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (dom.viewSettings && !dom.viewSettings.classList.contains('hidden')) {
        // Prevent the browser from closing the action popup on Escape while
        // navigating back from Settings or dismissing the inline confirmation.
        e.preventDefault();
        if (settingsForm.dismissSettingsResetConfirm(true)) return;
        closeSettings();
        return;
      }
      if (actions.closeFormatMenu(true)) {
        e.preventDefault();
        return;
      }
      if (settingsForm.dismissSingleMediaConsent(true)) {
        e.preventDefault();
        return;
      }
      if (batchUi.dismissBatchResetConfirm(true)) {
        e.preventDefault();
        return;
      }
      if (settingsForm.dismissBatchMediaConsent(true)) {
        e.preventDefault();
        return;
      }
      if (batchEngine.collapseBatchOptions(true)) {
        e.preventDefault();
      }
    },
    { signal }
  );

  // ─── Boot feature modules ─────────────────────────────────────────
  batchEngine.init();
  exportMode.init();
  settingsForm.init();
  actions.init();
  void batchUi.init();
  void initReviewBanner(dom, signal);

  return {
    dispose: () => controller.abort(),
  };
}
