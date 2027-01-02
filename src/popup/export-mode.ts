// Tier-1 export mode: Single ↔ Batch. Initial routing obeys strict precedence:
//   1. Active Scroll or GraphQL batch run → Batch (on that job's source)
//   2. Active tab on Bookmarks, Likes, or Profile → Batch (that source)
//   3. Otherwise restore lastExportMode (never auto-exiting Batch on /status/)

import type { BatchSource, GraphqlBatchSource } from '../types/messages';
import { hostMatches } from '../shared/media';
import { isLedgerSource } from '../shared/storage-keys';
import { pageSourceOfPath } from '../shared/x-routes';
import type { SettingsForm } from './settings-form';
import type { BatchEngineUi } from './batch-engine-ui';
import type { PopupActions } from './actions';
import type { PopupDom } from './dom';

const EXPORT_MODE_KEY = 'lastExportMode';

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

interface ExportModeDeps {
  settingsForm: Pick<
    SettingsForm,
    'dismissBatchMediaConsent' | 'dismissSingleMediaConsent' | 'syncBatchControls'
  >;
  batchEngine: Pick<
    BatchEngineUi,
    'collapseBatchOptions' | 'syncBatchEngineVisibility' | 'updateBatchOptionsSummary'
  >;
  actions: Pick<PopupActions, 'closeFormatMenu' | 'refreshSingleReadiness'>;
}

export function createExportMode(dom: PopupDom, deps: ExportModeDeps, signal: AbortSignal) {
  const {
    batchReadiness,
    batchResetConfirm,
    batchSection,
    panelSingle,
    singleReadiness,
    tabBatch,
    tabSingle,
  } = dom;
  const { settingsForm, batchEngine, actions } = deps;

  let currentSingle = true;
  let userChoseMode = false;

  function applyInitialExportMode(single: boolean): void {
    if (userChoseMode || signal.aborted) return;
    setExportMode(single, false);
  }

  function setExportMode(single: boolean, persist = true): void {
    const wasSingle = currentSingle;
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
      settingsForm.dismissBatchMediaConsent(false);
      batchEngine.collapseBatchOptions(false);
      if (!wasSingle) void actions.refreshSingleReadiness();
    } else {
      actions.closeFormatMenu(false);
      settingsForm.dismissSingleMediaConsent(false);
    }
    // Engine controls ride with the export mode too (batch-only).
    batchEngine.syncBatchEngineVisibility(single);
    settingsForm.syncBatchControls();
    batchEngine.updateBatchOptionsSummary();
    if (persist) chrome.storage.local.set({ [EXPORT_MODE_KEY]: single ? 'single' : 'batch' });
  }

  function init(): void {
    if (tabSingle) tabSingle.tabIndex = currentSingle ? 0 : -1;
    if (tabBatch) tabBatch.tabIndex = currentSingle ? -1 : 0;

    tabSingle?.addEventListener(
      'click',
      () => {
        userChoseMode = true;
        setExportMode(true);
      },
      { signal }
    );
    tabBatch?.addEventListener(
      'click',
      () => {
        userChoseMode = true;
        setExportMode(false);
      },
      { signal }
    );
    const tabList = tabSingle?.parentElement;
    tabList?.addEventListener(
      'keydown',
      (e) => {
        if (
          e.key !== 'ArrowLeft' &&
          e.key !== 'ArrowRight' &&
          e.key !== 'Home' &&
          e.key !== 'End'
        ) {
          return;
        }
        e.preventDefault();
        const nextSingle =
          e.key === 'Home' ? true : e.key === 'End' ? false : !currentSingle;
        userChoseMode = true;
        setExportMode(nextSingle);
        (nextSingle ? tabSingle : tabBatch)?.focus();
      },
      { signal }
    );
  }

  return {
    init,
    applyInitialExportMode,
  };
}

export type ExportMode = ReturnType<typeof createExportMode>;
