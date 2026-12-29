// Tier-1 export mode: Single ↔ Batch. Initial routing obeys strict precedence:
//   1. Active Scroll or GraphQL batch run → Batch (on that job's source)
//   2. Active tab on Bookmarks, Likes, or Profile → Batch (that source)
//   3. Otherwise restore lastExportMode (never auto-exiting Batch on /status/)

import type { BatchSource, GraphqlBatchSource } from '../types/messages';
import { hostMatches } from '../shared/media';
import { isLedgerSource } from '../shared/storage-keys';
import { pageSourceOfPath } from '../shared/x-routes';
import {
  dismissBatchMediaConsent,
  dismissSingleMediaConsent,
  syncBatchControls,
} from './settings-form';
import {
  collapseBatchOptions,
  syncBatchEngineVisibility,
  updateBatchOptionsSummary,
} from './batch-engine-ui';
import { closeFormatMenu } from './actions';
import { batchReadiness, batchResetConfirm, batchSection, singleReadiness } from './dom';

export const EXPORT_MODE_KEY = 'lastExportMode';

const tabSingle = document.getElementById('tab-mode-single') as HTMLButtonElement | null;
const tabBatch = document.getElementById('tab-mode-batch') as HTMLButtonElement | null;
const panelSingle = document.getElementById('panel-single');
let currentSingle = true;
let userChoseMode = false;

export interface InitialPopupRouteInput {
  activeScrollRun?: { active: boolean; origin?: BatchSource };
  activeGraphqlRun?: { active: boolean; source?: GraphqlBatchSource };
  activeTabUrl?: string;
  savedExportMode?: unknown;
}

export interface InitialPopupRoute {
  mode: 'single' | 'batch';
  batchSource?: BatchSource;
}

export function resolveInitialPopupRoute(input: InitialPopupRouteInput): InitialPopupRoute {
  if (input.activeScrollRun?.active) {
    return { mode: 'batch', batchSource: input.activeScrollRun.origin };
  }
  if (input.activeGraphqlRun?.active) {
    return { mode: 'batch', batchSource: input.activeGraphqlRun.source };
  }
  if (input.activeTabUrl && hostMatches(input.activeTabUrl, 'x.com', 'www.x.com')) {
    try {
      const page = pageSourceOfPath(new URL(input.activeTabUrl).pathname);
      if (page && isLedgerSource(page.source)) {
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
  batchSection?.classList.toggle('hidden', single);
  singleReadiness?.classList.toggle('hidden', !single);
  batchReadiness?.classList.toggle('hidden', single);
  if (single) {
    batchResetConfirm?.classList.add('hidden');
    dismissBatchMediaConsent(false);
    collapseBatchOptions(false);
  } else {
    closeFormatMenu(false);
    dismissSingleMediaConsent(false);
  }
  // Engine controls ride with the export mode too (batch-only).
  syncBatchEngineVisibility(single);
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
}
