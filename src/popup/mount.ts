// Root-mounted popup lifecycle. Wires the three deep view modules (Settings,
// Single Export, Batch Export) plus ExportMode onto a resolved PopupDom backed
// by a single AbortController so dispose() tears down every DOM, document, and
// chrome.* listener, port, and timer cleanly.

import { applyI18n } from './i18n';
import { queryPopupDom, type PopupRoot } from './dom';
import { createXAccess } from './x-access';
import { createSurfaceStack, SURFACE_PRIORITY } from './surfaces';
import { createSettingsForm } from './settings-form';
import { createSingleView, type SingleView } from './single';
import { createBatchView, type BatchView } from './batch';
import { createExportMode, type ExportMode } from './export-mode';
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

  // ─── Deep view controllers ────────────────────────────────────────
  const surfaces = createSurfaceStack(signal);
  const xAccess = createXAccess(signal);

  let single!: SingleView;
  let batch!: BatchView;
  let exportMode!: ExportMode;

  const settingsForm = createSettingsForm(
    dom,
    surfaces,
    {
      onLoaded: (settings) => {
        single.applySettings(settings);
        batch.applySettings(settings);
      },
      onRepostsChanged: (includeReposts) => batch.syncIncludeReposts(includeReposts),
      onLedgerReset: () => batch.onLedgerReset(),
    },
    signal
  );

  single = createSingleView(
    dom,
    {
      xAccess,
      surfaces,
      readSettings: () => settingsForm.readSettings(),
      onFormatChange: (format) => settingsForm.setSingleFormat(format),
      onSaveLocalChange: (value) => {
        settingsForm.setSaveLocal(value);
        batch.syncSaveLocal(value);
      },
      onBatchZipChange: (enabled) => {
        settingsForm.setBatchZip(enabled);
        batch.syncBatchZip(enabled);
      },
    },
    signal
  );

  batch = createBatchView(
    dom,
    {
      xAccess,
      surfaces,
      applyInitialExportMode: (isSingle) => exportMode.applyInitialExportMode(isSingle),
      onBatchFormatChange: (format) => settingsForm.setBatchFormat(format),
      onBatchOutputChange: (output) => settingsForm.setBatchOutput(output),
      onBatchZipChange: (enabled) => {
        settingsForm.setBatchZip(enabled);
        single.syncBatchZip(enabled);
      },
      onSaveLocalChange: (value) => {
        settingsForm.setSaveLocal(value);
        single.syncSaveLocal(value);
      },
    },
    signal
  );

  exportMode = createExportMode(
    dom,
    {
      onModeChange: (isSingle) => batch.setInBatchMode(!isSingle),
      refreshSingleReadiness: () => single.refreshReadiness(),
      surfaces,
    },
    signal
  );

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

  // ─── Boot view modules ────────────────────────────────────────────
  exportMode.init();
  settingsForm.init();
  single.init();
  void batch.init();
  void initReviewBanner(dom, signal);

  return {
    dispose: () => controller.abort(),
  };
}
