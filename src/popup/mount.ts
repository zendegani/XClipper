// Root-mounted popup lifecycle. Wires all feature controllers onto a resolved
// PopupDom backed by a single AbortController so dispose() tears down every
// DOM, window, document, and chrome.* listener, port, and timer cleanly.

import { applyI18n } from './i18n';
import { queryPopupDom, type PopupRoot } from './dom';
import { createXAccess } from './x-access';
import { createSurfaceStack, SURFACE_PRIORITY } from './surfaces';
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
  const surfaces = createSurfaceStack(signal);
  const xAccess = createXAccess(signal);
  const batchEngine = createBatchEngineUi(dom, xAccess, surfaces, signal);
  const settingsForm = createSettingsForm(dom, xAccess, batchEngine, surfaces, signal);
  const actions = createActions(dom, settingsForm, surfaces, signal);
  const exportMode = createExportMode(dom, { settingsForm, batchEngine, actions, surfaces }, signal);
  const batchUi = createBatchUi(dom, { exportMode, batchEngine, surfaces }, signal);

  // ─── View switching: main ↔ settings ──────────────────────────────
  function hideSettingsView(restoreFocus: boolean): void {
    dom.viewSettings?.classList.add('hidden');
    dom.headerSettingsBar?.classList.add('hidden');
    dom.viewMain?.classList.remove('hidden');
    dom.headerMainBar?.classList.remove('hidden');
    if (restoreFocus) dom.btnSettings?.focus();
  }

  function openSettings(): void {
    surfaces.dismissScope('single', false);
    surfaces.dismissScope('batch', false);
    dom.viewMain?.classList.add('hidden');
    dom.headerMainBar?.classList.add('hidden');
    dom.viewSettings?.classList.remove('hidden');
    dom.headerSettingsBar?.classList.remove('hidden');
    dom.btnBack?.focus();
  }

  function closeSettings(): void {
    surfaces.dismissScope('settings', false);
    dom.btnSettings?.focus();
  }

  surfaces.register({
    scope: 'settings',
    priority: SURFACE_PRIORITY.settingsView,
    isOpen: () => Boolean(dom.viewSettings && !dom.viewSettings.classList.contains('hidden')),
    dismiss: hideSettingsView,
  });
  surfaces.attachEscape(dom.doc);

  dom.btnSettings?.addEventListener('click', openSettings, { signal });
  dom.btnBack?.addEventListener('click', closeSettings, { signal });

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
