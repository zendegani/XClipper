// Root-scoped element references for the popup. Every document.getElementById
// lookup in src/popup/ stays inside this module; callers receive a PopupDom
// snapshot resolved by queryPopupDom(root) when mounting a popup instance.

export type PopupRoot = Document | HTMLElement;

function byId<T extends HTMLElement>(root: PopupRoot, id: string): T | null {
  if (root instanceof Document) {
    return root.getElementById(id) as T | null;
  }
  return root.querySelector<T>(`[id="${id}"]`);
}

export function queryPopupDom(root: PopupRoot) {
  const doc = root instanceof Document ? root : root.ownerDocument;

  const sectionDetailsById = new Map<string, HTMLDetailsElement>();
  root.querySelectorAll<HTMLDetailsElement>('details.option-group[data-section-id]').forEach((el) => {
    const id = el.dataset.sectionId;
    if (id) sectionDetailsById.set(id, el);
  });

  const helpDisclosureToggles = Array.from(
    root.querySelectorAll<HTMLButtonElement>('button.xc-help-toggle')
  ).flatMap((button) => {
    const targetId = button.getAttribute('aria-controls');
    const panel = targetId ? byId<HTMLElement>(root, targetId) : null;
    return panel ? [{ button, panel }] : [];
  });

  return {
    root,
    doc,

    // ─── Header, View Switching, Mode Tabs, & Review Banner ──────────
    headerVersion: byId<HTMLAnchorElement>(root, 'header-version'),
    settingsVersion: byId<HTMLAnchorElement>(root, 'settings-version'),
    linkSupport: byId<HTMLAnchorElement>(root, 'link-support'),
    linkStore: byId<HTMLAnchorElement>(root, 'link-store'),
    viewMain: byId<HTMLElement>(root, 'view-main'),
    viewSettings: byId<HTMLElement>(root, 'view-settings'),
    headerMainBar: byId<HTMLDivElement>(root, 'header-main-bar'),
    headerSettingsBar: byId<HTMLDivElement>(root, 'header-settings-bar'),
    btnSettings: byId<HTMLButtonElement>(root, 'btn-settings'),
    btnBack: byId<HTMLButtonElement>(root, 'btn-back'),
    tabSingle: byId<HTMLButtonElement>(root, 'tab-mode-single'),
    tabBatch: byId<HTMLButtonElement>(root, 'tab-mode-batch'),
    panelSingle: byId<HTMLDivElement>(root, 'panel-single'),
    reviewBanner: byId<HTMLDivElement>(root, 'review-banner'),
    reviewRate: byId<HTMLButtonElement>(root, 'review-rate'),
    reviewLater: byId<HTMLButtonElement>(root, 'review-later'),
    reviewClose: byId<HTMLButtonElement>(root, 'review-close'),

    // ─── Single Readiness Strip ──────────────────────────────────────
    singleReadiness: byId<HTMLDivElement>(root, 'single-readiness') as HTMLDivElement,
    singleReadinessPill: byId<HTMLSpanElement>(root, 'single-readiness-pill') as HTMLSpanElement,
    singleReadinessStatus: byId<HTMLSpanElement>(root, 'single-readiness-status') as HTMLSpanElement,
    singleReadinessCounts: byId<HTMLSpanElement>(root, 'single-readiness-counts') as HTMLSpanElement,
    singleReadinessSub: byId<HTMLSpanElement>(root, 'single-readiness-sub') as HTMLSpanElement,
    btnSingleReadinessReload: byId<HTMLButtonElement>(root, 'btn-single-readiness-reload') as HTMLButtonElement,

    // ─── Single Save locally + Zip + consent/reload + Obsidian note ──
    saveLocalSingleCard: byId<HTMLDivElement>(root, 'save-local-single-card') as HTMLDivElement,
    saveLocalSingle: byId<HTMLDivElement>(root, 'save-local-single'),
    saveLocalSingleButtons: Array.from(
      root.querySelectorAll<HTMLButtonElement>('#save-local-single [data-save-local]')
    ),
    singleMediaMdNote: byId<HTMLParagraphElement>(root, 'single-media-md-note') as HTMLParagraphElement,
    singleZipRow: byId<HTMLLabelElement>(root, 'single-zip-row') as HTMLLabelElement,
    chkZipSingle: byId<HTMLInputElement>(root, 'chk-zip-single') as HTMLInputElement,
    singleZipNote: byId<HTMLParagraphElement>(root, 'single-zip-note') as HTMLParagraphElement,
    singleMediaPermissionCard: byId<HTMLDivElement>(root, 'single-media-permission-card') as HTMLDivElement,
    btnSingleMediaAllow: byId<HTMLButtonElement>(root, 'btn-single-media-allow') as HTMLButtonElement,
    btnSingleMediaCancel: byId<HTMLButtonElement>(root, 'btn-single-media-cancel') as HTMLButtonElement,
    singleMediaReloadCard: byId<HTMLDivElement>(root, 'single-media-reload-card') as HTMLDivElement,
    btnSingleMediaReload: byId<HTMLButtonElement>(root, 'btn-single-media-reload') as HTMLButtonElement,
    btnSingleMediaReloadDismiss: byId<HTMLButtonElement>(
      root,
      'btn-single-media-reload-dismiss'
    ) as HTMLButtonElement,
    singleObsidianMdNote: byId<HTMLParagraphElement>(root, 'single-obsidian-md-note') as HTMLParagraphElement,

    // ─── Action buttons + status line ────────────────────────────────
    btnDownload: byId<HTMLButtonElement>(root, 'btn-download') as HTMLButtonElement,
    btnCopy: byId<HTMLButtonElement>(root, 'btn-copy') as HTMLButtonElement,
    btnPdf: byId<HTMLButtonElement>(root, 'btn-pdf') as HTMLButtonElement,
    btnObsidian: byId<HTMLButtonElement>(root, 'btn-obsidian') as HTMLButtonElement,
    statusEl: byId<HTMLDivElement>(root, 'status') as HTMLDivElement,

    // ─── Single-export format selector (md + html / json / txt / csv) ─
    fmtButtons: Array.from(root.querySelectorAll<HTMLButtonElement>('.btn-fmt')),
    btnFmtTrigger: byId<HTMLButtonElement>(root, 'btn-fmt-trigger') as HTMLButtonElement,
    fmtTriggerValue: byId<HTMLSpanElement>(root, 'fmt-trigger-value') as HTMLSpanElement,
    fmtMenu: byId<HTMLDivElement>(root, 'fmt-menu') as HTMLDivElement,

    // ─── Batch Readiness Strip ───────────────────────────────────────
    batchReadiness: byId<HTMLDivElement>(root, 'batch-readiness') as HTMLDivElement,
    batchReadinessPill: byId<HTMLSpanElement>(root, 'batch-readiness-pill') as HTMLSpanElement,
    batchReadinessStatus: byId<HTMLSpanElement>(root, 'batch-readiness-status') as HTMLSpanElement,
    batchReadinessCount: byId<HTMLSpanElement>(root, 'batch-readiness-count') as HTMLSpanElement,
    btnBatchResetQueue: byId<HTMLButtonElement>(root, 'btn-batch-reset-queue') as HTMLButtonElement,
    btnBatchReset: byId<HTMLButtonElement>(root, 'btn-batch-reset') as HTMLButtonElement,
    batchResetConfirm: byId<HTMLDivElement>(root, 'batch-reset-confirm') as HTMLDivElement,
    batchResetConfirmText: byId<HTMLDivElement>(root, 'batch-reset-confirm-text') as HTMLDivElement,
    btnBatchResetConfirm: byId<HTMLButtonElement>(root, 'btn-batch-reset-confirm') as HTMLButtonElement,
    btnBatchResetCancel: byId<HTMLButtonElement>(root, 'btn-batch-reset-cancel') as HTMLButtonElement,

    // ─── Batch Sources (3 primary + 2 Scroll-only) & Fetch mode ──────
    batchSection: byId<HTMLDivElement>(root, 'batch-section') as HTMLDivElement,
    batchTabs: byId<HTMLDivElement>(root, 'batch-tabs') as HTMLDivElement,
    tabBatchBookmarks: byId<HTMLButtonElement>(root, 'tab-batch-bookmarks') as HTMLButtonElement,
    tabBatchLikes: byId<HTMLButtonElement>(root, 'tab-batch-likes') as HTMLButtonElement,
    tabBatchProfile: byId<HTMLButtonElement>(root, 'tab-batch-profile') as HTMLButtonElement,
    tabBatchTimeline: byId<HTMLButtonElement>(root, 'tab-batch-timeline') as HTMLButtonElement,
    tabBatchSelection: byId<HTMLButtonElement>(root, 'tab-batch-selection') as HTMLButtonElement,
    batchTaskBox: byId<HTMLDivElement>(root, 'batch-task-box') as HTMLDivElement,
    batchOneOffNote: byId<HTMLParagraphElement>(root, 'batch-one-off-note') as HTMLParagraphElement,
    fetchRecent: byId<HTMLButtonElement>(root, 'fetch-mode-recent') as HTMLButtonElement,
    fetchResume: byId<HTMLButtonElement>(root, 'fetch-mode-resume') as HTMLButtonElement,
    fetchDateRangeButton: byId<HTMLButtonElement>(root, 'fetch-mode-daterange') as HTMLButtonElement,
    fetchModeCaption: byId<HTMLParagraphElement>(root, 'fetch-mode-caption') as HTMLParagraphElement,
    fetchDateRange: byId<HTMLDivElement>(root, 'graphql-date-range') as HTMLDivElement,
    fetchDateFrom: byId<HTMLInputElement>(root, 'graphql-date-from') as HTMLInputElement,
    fetchDateTo: byId<HTMLInputElement>(root, 'graphql-date-to') as HTMLInputElement,
    fetchDateClear: byId<HTMLButtonElement>(root, 'graphql-date-clear') as HTMLButtonElement,

    // ─── Collapsible 2x2 Batch Options ───────────────────────────────
    batchOptsBox: byId<HTMLDivElement>(root, 'batch-opts-box') as HTMLDivElement,
    batchOptsTrigger: byId<HTMLButtonElement>(root, 'batch-opts-trigger') as HTMLButtonElement,
    batchOptsBody: byId<HTMLDivElement>(root, 'batch-opts-body') as HTMLDivElement,
    batchOptionsSummary: byId<HTMLSpanElement>(root, 'batch-options-summary') as HTMLSpanElement,
    batchEngineSelect: byId<HTMLSelectElement>(root, 'batch-engine') as HTMLSelectElement,
    batchFormatSelect: byId<HTMLSelectElement>(root, 'batch-format') as HTMLSelectElement,
    batchOutputSelect: byId<HTMLSelectElement>(root, 'batch-output') as HTMLSelectElement,
    batchCsvLockNote: byId<HTMLParagraphElement>(root, 'batch-csv-lock-note') as HTMLParagraphElement,
    batchMediaMdNote: byId<HTMLParagraphElement>(root, 'batch-media-md-note') as HTMLParagraphElement,
    batchZipRow: byId<HTMLLabelElement>(root, 'batch-zip-row') as HTMLLabelElement,
    batchZipNote: byId<HTMLParagraphElement>(root, 'batch-zip-note') as HTMLParagraphElement,
    batchRepostsRow: byId<HTMLLabelElement>(root, 'batch-reposts-row') as HTMLLabelElement,
    chkZip: byId<HTMLInputElement>(root, 'chk-zip') as HTMLInputElement,

    // ─── Batch Consent, Setup Checklist, Recovery Cards, & Live Dock ─
    batchPermissionCard: byId<HTMLDivElement>(root, 'batch-permission-card') as HTMLDivElement,
    btnPermissionAllow: byId<HTMLButtonElement>(root, 'btn-permission-allow') as HTMLButtonElement,
    btnPermissionScroll: byId<HTMLButtonElement>(root, 'btn-permission-scroll') as HTMLButtonElement,
    batchMediaPermissionCard: byId<HTMLDivElement>(root, 'batch-media-permission-card') as HTMLDivElement,
    btnBatchMediaAllow: byId<HTMLButtonElement>(root, 'btn-batch-media-allow') as HTMLButtonElement,
    btnBatchMediaCancel: byId<HTMLButtonElement>(root, 'btn-batch-media-cancel') as HTMLButtonElement,
    graphqlSteps: byId<HTMLDivElement>(root, 'graphql-steps') as HTMLDivElement,
    graphqlChecklistTitle: byId<HTMLSpanElement>(root, 'graphql-checklist-title') as HTMLSpanElement,
    btnUseScroll: byId<HTMLButtonElement>(root, 'btn-use-scroll') as HTMLButtonElement,
    btnFixStepPage: byId<HTMLButtonElement>(root, 'btn-fix-step-page') as HTMLButtonElement,
    btnFixStepTweet: byId<HTMLButtonElement>(root, 'btn-fix-step-tweet') as HTMLButtonElement,
    graphqlStepTweetHelp: byId<HTMLParagraphElement>(root, 'graphql-step-tweet-help') as HTMLParagraphElement,
    graphqlStepPage: byId<HTMLDivElement>(root, 'graphql-step-page') as HTMLDivElement,
    graphqlStepTweet: byId<HTMLDivElement>(root, 'graphql-step-tweet') as HTMLDivElement,
    batchRateLimit: byId<HTMLDivElement>(root, 'batch-rate-limit') as HTMLDivElement,
    batchRateLimitTitle: byId<HTMLDivElement>(root, 'batch-rate-limit-title') as HTMLDivElement,
    btnRateLimitDismiss: byId<HTMLButtonElement>(root, 'btn-rate-limit-dismiss') as HTMLButtonElement,
    batchExhausted: byId<HTMLDivElement>(root, 'batch-exhausted') as HTMLDivElement,
    batchExhaustedTitle: byId<HTMLDivElement>(root, 'batch-exhausted-title') as HTMLDivElement,
    batchExhaustedBody: byId<HTMLDivElement>(root, 'batch-exhausted-body') as HTMLDivElement,
    btnExhaustedDismiss: byId<HTMLButtonElement>(root, 'btn-exhausted-dismiss') as HTMLButtonElement,
    floodHint: byId<HTMLDivElement>(root, 'flood-hint') as HTMLDivElement,
    floodFix: byId<HTMLButtonElement>(root, 'flood-fix') as HTMLButtonElement,
    btnBatch: byId<HTMLButtonElement>(root, 'btn-batch') as HTMLButtonElement,
    btnBatchLabel: byId<HTMLSpanElement>(root, 'btn-batch-label') as HTMLSpanElement,
    batchProgress: byId<HTMLDivElement>(root, 'batch-progress') as HTMLDivElement,
    batchBar: byId<HTMLDivElement>(root, 'batch-bar') as HTMLDivElement,
    batchBarFill: byId<HTMLDivElement>(root, 'batch-bar-fill') as HTMLDivElement,
    batchProgressText: byId<HTMLSpanElement>(root, 'batch-progress-text') as HTMLSpanElement,
    batchProgressCount: byId<HTMLSpanElement>(root, 'batch-progress-count') as HTMLSpanElement,
    batchProgressActions: byId<HTMLDivElement>(root, 'batch-progress-actions') as HTMLDivElement,
    batchProgressNote: byId<HTMLSpanElement>(root, 'batch-progress-note') as HTMLSpanElement,
    batchControls: root.querySelector<HTMLElement>('.batch-controls'),
    btnBatchPause: byId<HTMLButtonElement>(root, 'btn-batch-pause') as HTMLButtonElement,
    btnBatchCancel: byId<HTMLButtonElement>(root, 'btn-batch-cancel') as HTMLButtonElement,

    // ─── Settings checkboxes ─────────────────────────────────────────
    saveLocalField: byId<HTMLDivElement>(root, 'save-local-field') as HTMLDivElement,
    saveLocalSelect: byId<HTMLSelectElement>(root, 'save-local') as HTMLSelectElement,
    chkMetadata: byId<HTMLInputElement>(root, 'chk-include-metadata') as HTMLInputElement,
    chkCloseTab: byId<HTMLInputElement>(root, 'chk-close-tab') as HTMLInputElement,
    chkInlineCopies: byId<HTMLInputElement>(root, 'chk-inline-copies') as HTMLInputElement,
    chkShowInline: byId<HTMLInputElement>(root, 'chk-show-inline') as HTMLInputElement,
    chkInlineStats: byId<HTMLInputElement>(root, 'chk-inline-stats') as HTMLInputElement,
    chkIncludeReposts: byId<HTMLInputElement>(root, 'chk-include-reposts') as HTMLInputElement,
    chkObsidianFriendly: byId<HTMLInputElement>(root, 'chk-obsidian-friendly') as HTMLInputElement,

    // ─── Settings text inputs ────────────────────────────────────────
    txtObsidianVault: byId<HTMLInputElement>(root, 'txt-obsidian-vault') as HTMLInputElement,
    txtDownloadFolder: byId<HTMLInputElement>(root, 'txt-download-folder') as HTMLInputElement,
    txtObsidianFolder: byId<HTMLInputElement>(root, 'txt-obsidian-folder') as HTMLInputElement,
    txtObsidianTags: byId<HTMLInputElement>(root, 'txt-obsidian-tags') as HTMLInputElement,
    txtFilenameTemplate: byId<HTMLInputElement>(root, 'txt-filename-template') as HTMLInputElement,

    // ─── Previews + tags controls ────────────────────────────────────
    tagsPreview: byId<HTMLElement>(root, 'obsidian-tags-preview') as HTMLElement,
    btnTagsReset: byId<HTMLButtonElement>(root, 'btn-obsidian-tags-reset') as HTMLButtonElement,
    tagsAutocomplete: byId<HTMLDivElement>(root, 'obsidian-tags-autocomplete') as HTMLDivElement,
    tagsFieldContainer: byId<HTMLElement>(root, 'obsidian-tags-label') as HTMLElement,
    filenamePreview: byId<HTMLElement>(root, 'filename-preview') as HTMLElement,
    filenameAutocomplete: byId<HTMLDivElement>(root, 'filename-template-autocomplete') as HTMLDivElement,

    // ─── Settings Export ledger global reset ─────────────────────────
    btnSettingsResetAll: byId<HTMLButtonElement>(root, 'btn-settings-reset-all') as HTMLButtonElement,
    settingsResetConfirm: byId<HTMLDivElement>(root, 'settings-reset-confirm') as HTMLDivElement,
    btnSettingsResetConfirm: byId<HTMLButtonElement>(root, 'btn-settings-reset-confirm') as HTMLButtonElement,
    btnSettingsResetCancel: byId<HTMLButtonElement>(root, 'btn-settings-reset-cancel') as HTMLButtonElement,
    settingsResetStatus: byId<HTMLSpanElement>(root, 'settings-reset-status') as HTMLSpanElement,

    // ─── Settings sections, frontmatter picker, & inline disclosures ─
    sectionDetailsById,
    fieldCheckboxes: Array.from(root.querySelectorAll<HTMLInputElement>('.fm-field-input')),
    fmPickerLists: Array.from(root.querySelectorAll<HTMLElement>('.fm-picker-list')),
    fmPicker: root.querySelector<HTMLElement>('.fm-picker'),
    fmPickerSelectAllButtons: Array.from(
      root.querySelectorAll<HTMLButtonElement>('.fm-picker-select-all')
    ),
    helpDisclosureToggles,
  };
}

export type PopupDom = ReturnType<typeof queryPopupDom>;
