// Tier-1 export mode: Single ↔ Batch. The selection is remembered across
// popup opens, and batch-ui forces Batch when it finds a job already running
// so reopening the popup mid-job lands on the progress, not on Single.

import { syncBatchControls } from './settings-form';
import { syncBatchEngineVisibility, updateBatchOptionsSummary } from './batch-engine-ui';
import { batchDedupRow, batchOptionsSummary, batchOutputHeading, exportSettingsTitle } from './dom';

const EXPORT_MODE_KEY = 'lastExportMode';
const OPEN_KEY = 'exportSettingsOpen';

const t = (key: string, fallback: string): string => chrome.i18n.getMessage(key) || fallback;

const tabSingle = document.getElementById('tab-mode-single');
const tabBatch = document.getElementById('tab-mode-batch');
const panelSingle = document.getElementById('panel-single');
const panelBatch = document.getElementById('batch-section');
const headerHint = document.querySelector<HTMLElement>('.popup-header .hint');
// Format + output controls only apply to batch runs, so they ride with the mode.
const batchFormatControls = document.getElementById('batch-format-controls');
// Export settings is collapsible; default expanded in Single, collapsed in Batch
// so the Batch resting state stays compact. Per-mode fold state is persisted below.
const exportSettings = document.getElementById('export-settings') as HTMLDetailsElement | null;
const openState = { single: true, batch: false };
let currentSingle = true;

export function setExportMode(single: boolean, persist = true): void {
  currentSingle = single;
  tabSingle?.classList.toggle('active', single);
  tabBatch?.classList.toggle('active', !single);
  tabSingle?.setAttribute('aria-selected', String(single));
  tabBatch?.setAttribute('aria-selected', String(!single));
  panelSingle?.classList.toggle('hidden', !single);
  panelBatch?.classList.toggle('hidden', single);
  batchFormatControls?.classList.toggle('hidden', single);
  batchOutputHeading?.classList.toggle('hidden', single);
  batchOptionsSummary?.classList.toggle('hidden', single);
  headerHint?.classList.toggle('hidden', !single);
  if (single) batchDedupRow?.classList.add('hidden');
  if (exportSettingsTitle) {
    exportSettingsTitle.textContent = single
      ? t('group_export', 'Export settings')
      : t('group_batch_options', 'Batch options');
  }
  if (exportSettings) exportSettings.open = single ? openState.single : openState.batch;
  // Engine controls ride with the export mode too (batch-only).
  syncBatchEngineVisibility(single);
  // The format-gated toggle disabling depends on mode, so re-sync after the
  // batch controls' visibility flips.
  syncBatchControls();
  updateBatchOptionsSummary();
  if (persist) chrome.storage.local.set({ [EXPORT_MODE_KEY]: single ? 'single' : 'batch' });
}

export function initExportModeTabs(): void {
  tabSingle?.addEventListener('click', () => setExportMode(true));
  tabBatch?.addEventListener('click', () => setExportMode(false));
  const tabList = tabSingle?.parentElement;
  tabList?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const nextSingle = !currentSingle;
    setExportMode(nextSingle);
    (nextSingle ? tabSingle : tabBatch)?.focus();
  });
  // Remember the fold the user leaves each mode in, so it survives re-open.
  exportSettings?.addEventListener('toggle', () => {
    openState[currentSingle ? 'single' : 'batch'] = exportSettings.open;
    chrome.storage.local.set({ [OPEN_KEY]: openState });
  });
  chrome.storage.local.get([EXPORT_MODE_KEY, OPEN_KEY], (res) => {
    const saved = res[OPEN_KEY] as Partial<typeof openState> | undefined;
    if (saved) {
      if (typeof saved.single === 'boolean') openState.single = saved.single;
      if (typeof saved.batch === 'boolean') openState.batch = saved.batch;
    }
    if (res[EXPORT_MODE_KEY] === 'batch') setExportMode(false, false);
    else if (exportSettings) exportSettings.open = openState.single;
  });
}
