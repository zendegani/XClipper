// Tier-1 export mode: Single ↔ Batch. Initial routing obeys strict precedence:
//   1. Active Scroll or GraphQL batch run → Batch (on that job's source)
//   2. Active tab on Bookmarks, Likes, or Profile → Batch (that source)
//   3. Otherwise restore lastExportMode (never auto-exiting Batch on /status/)

import type { BatchSource, GraphqlBatchSource } from '../types/messages';
import { hostMatches } from '../shared/media';
import { pageSourceOfPath } from '../shared/x-routes';
import { syncBatchControls } from './settings-form';
import { syncBatchEngineVisibility, updateBatchOptionsSummary } from './batch-engine-ui';
import { batchDedupRow, batchOptionsSummary, batchOutputHeading, exportSettingsTitle } from './dom';

export const EXPORT_MODE_KEY = 'lastExportMode';
const OPEN_KEY = 'exportSettingsOpen';

const t = (key: string, fallback: string): string => chrome.i18n.getMessage(key) || fallback;

const tabSingle = document.getElementById('tab-mode-single') as HTMLButtonElement | null;
const tabBatch = document.getElementById('tab-mode-batch') as HTMLButtonElement | null;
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
let userChoseMode = false;

export interface InitialPopupRouteInput {
  activeScrollOrigin?: BatchSource;
  activeGraphqlRun?: { active: boolean; source?: GraphqlBatchSource };
  activeTabUrl?: string;
  savedExportMode?: unknown;
}

export interface InitialPopupRoute {
  mode: 'single' | 'batch';
  batchSource?: BatchSource;
}

export function resolveInitialPopupRoute(input: InitialPopupRouteInput): InitialPopupRoute {
  if (input.activeScrollOrigin) {
    return { mode: 'batch', batchSource: input.activeScrollOrigin };
  }
  if (input.activeGraphqlRun?.active) {
    return { mode: 'batch', batchSource: input.activeGraphqlRun.source };
  }
  if (input.activeTabUrl && hostMatches(input.activeTabUrl, 'x.com', 'www.x.com')) {
    try {
      const page = pageSourceOfPath(new URL(input.activeTabUrl).pathname);
      if (page && (page.source === 'bookmarks' || page.source === 'likes' || page.source === 'profile')) {
        return { mode: 'batch', batchSource: page.source };
      }
    } catch {
      // malformed URL — fall through to lastExportMode
    }
  }
  return { mode: input.savedExportMode === 'batch' ? 'batch' : 'single' };
}

export function loadSavedExportMode(): Promise<unknown> {
  return new Promise((resolve) => {
    chrome.storage.local.get(EXPORT_MODE_KEY, (res) => resolve(res[EXPORT_MODE_KEY]));
  });
}

export function applyInitialExportMode(single: boolean): void {
  if (userChoseMode) return;
  setExportMode(single, false);
}

export function setExportMode(single: boolean, persist = true): void {
  currentSingle = single;
  tabSingle?.classList.toggle('active', single);
  tabBatch?.classList.toggle('active', !single);
  tabSingle?.setAttribute('aria-selected', String(single));
  tabBatch?.setAttribute('aria-selected', String(!single));
  if (tabSingle) tabSingle.tabIndex = single ? 0 : -1;
  if (tabBatch) tabBatch.tabIndex = single ? -1 : 0;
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
  if (tabSingle) tabSingle.tabIndex = currentSingle ? 0 : -1;
  if (tabBatch) tabBatch.tabIndex = currentSingle ? -1 : 0;

  tabSingle?.addEventListener('click', () => {
    userChoseMode = true;
    setExportMode(true);
  });
  tabBatch?.addEventListener('click', () => {
    userChoseMode = true;
    setExportMode(false);
  });
  const tabList = tabSingle?.parentElement;
  tabList?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const nextSingle =
      e.key === 'Home' ? true : e.key === 'End' ? false : !currentSingle;
    userChoseMode = true;
    setExportMode(nextSingle);
    (nextSingle ? tabSingle : tabBatch)?.focus();
  });
  // Remember the fold the user leaves each mode in, so it survives re-open.
  exportSettings?.addEventListener('toggle', () => {
    openState[currentSingle ? 'single' : 'batch'] = exportSettings.open;
    chrome.storage.local.set({ [OPEN_KEY]: openState });
  });
  chrome.storage.local.get([OPEN_KEY], (res) => {
    const saved = res[OPEN_KEY] as Partial<typeof openState> | undefined;
    if (saved) {
      if (typeof saved.single === 'boolean') openState.single = saved.single;
      if (typeof saved.batch === 'boolean') openState.batch = saved.batch;
    }
    if (exportSettings) exportSettings.open = currentSingle ? openState.single : openState.batch;
  });
}
