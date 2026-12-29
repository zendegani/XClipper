// Popup entry point. Wires the feature modules together; the actual
// behavior lives in:
//   - i18n.ts          — localize the DOM
//   - settings-form.ts — the settings view (restore + persist + previews)
//   - actions.ts       — the four single-export flows
//   - export-mode.ts   — Single ↔ Batch mode switching & initial routing
//   - batch-ui.ts      — source tabs, Scroll progress, batch dispatch
//   - batch-engine-ui.ts — engine selection & GraphQL progress
import { applyI18n } from './i18n';
import {
  dismissBatchMediaConsent,
  dismissSettingsResetConfirm,
  dismissSingleMediaConsent,
  initSettingsForm,
} from './settings-form';
import { closeFormatMenu, initActions } from './actions';
import { dismissBatchResetConfirm, initBatchUi } from './batch-ui';
import { initExportModeTabs } from './export-mode';
import { initReviewBanner } from './review-banner';
import { collapseBatchOptions, initBatchEngineUi } from './batch-engine-ui';
import { getStoreReviewUrl } from '../shared/review-prompt';

// ─── Header version badges & browser-aware store link ─────────────────

const versionText = `v${chrome.runtime.getManifest().version}`;
for (const id of ['header-version', 'settings-version']) {
  const el = document.getElementById(id);
  if (el) el.textContent = versionText;
}

const storeLink = document.getElementById('link-store') as HTMLAnchorElement | null;
if (storeLink) {
  storeLink.href = getStoreReviewUrl();
}

// ─── Initialize i18n ──────────────────────────────────────────────────

applyI18n();

// ─── View switching: main ↔ settings ──────────────────────────────────

const viewMain = document.getElementById('view-main');
const viewSettings = document.getElementById('view-settings');
const headerMainBar = document.getElementById('header-main-bar');
const headerSettingsBar = document.getElementById('header-settings-bar');
const btnSettings = document.getElementById('btn-settings') as HTMLButtonElement | null;
const btnBack = document.getElementById('btn-back') as HTMLButtonElement | null;

function openSettings(): void {
  dismissBatchResetConfirm(false);
  dismissBatchMediaConsent(false);
  collapseBatchOptions(false);
  closeFormatMenu(false);
  dismissSingleMediaConsent(false);
  viewMain?.classList.add('hidden');
  headerMainBar?.classList.add('hidden');
  viewSettings?.classList.remove('hidden');
  headerSettingsBar?.classList.remove('hidden');
  btnBack?.focus();
}

function closeSettings(): void {
  dismissSettingsResetConfirm(false);
  viewSettings?.classList.add('hidden');
  headerSettingsBar?.classList.add('hidden');
  viewMain?.classList.remove('hidden');
  headerMainBar?.classList.remove('hidden');
  btnSettings?.focus();
}

btnSettings?.addEventListener('click', openSettings);
btnBack?.addEventListener('click', closeSettings);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (viewSettings && !viewSettings.classList.contains('hidden')) {
    // Prevent the browser from closing the action popup on Escape while
    // navigating back from Settings or dismissing the inline confirmation.
    e.preventDefault();
    if (dismissSettingsResetConfirm(true)) return;
    closeSettings();
    return;
  }
  if (closeFormatMenu(true)) {
    e.preventDefault();
    return;
  }
  if (dismissSingleMediaConsent(true)) {
    e.preventDefault();
    return;
  }
  if (dismissBatchResetConfirm(true)) {
    e.preventDefault();
    return;
  }
  if (dismissBatchMediaConsent(true)) {
    e.preventDefault();
    return;
  }
  if (collapseBatchOptions(true)) {
    e.preventDefault();
  }
});

// ─── Feature modules ──────────────────────────────────────────────────

initBatchEngineUi();
initExportModeTabs();
initSettingsForm();
initActions();
void initBatchUi();
void initReviewBanner();
