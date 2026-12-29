// Shared element references for the popup. Resolved once at module load — the
// popup script runs after the document is parsed, so getElementById is safe
// here. Both the settings form and the action flows import from this module so
// neither owns the DOM lookups.

// ─── Header, View Switching, Mode Tabs, & Review Banner ──────────────
export const headerVersion = document.getElementById('header-version') as HTMLAnchorElement | null;
export const settingsVersion = document.getElementById('settings-version') as HTMLAnchorElement | null;
export const linkSupport = document.getElementById('link-support') as HTMLAnchorElement | null;
export const linkStore = document.getElementById('link-store') as HTMLAnchorElement | null;
export const viewMain = document.getElementById('view-main') as HTMLElement | null;
export const viewSettings = document.getElementById('view-settings') as HTMLElement | null;
export const headerMainBar = document.getElementById('header-main-bar') as HTMLDivElement | null;
export const headerSettingsBar = document.getElementById('header-settings-bar') as HTMLDivElement | null;
export const btnSettings = document.getElementById('btn-settings') as HTMLButtonElement | null;
export const btnBack = document.getElementById('btn-back') as HTMLButtonElement | null;
export const tabSingle = document.getElementById('tab-mode-single') as HTMLButtonElement | null;
export const tabBatch = document.getElementById('tab-mode-batch') as HTMLButtonElement | null;
export const panelSingle = document.getElementById('panel-single') as HTMLDivElement | null;
export const reviewBanner = document.getElementById('review-banner') as HTMLDivElement | null;
export const reviewRate = document.getElementById('review-rate') as HTMLButtonElement | null;
export const reviewLater = document.getElementById('review-later') as HTMLButtonElement | null;
export const reviewClose = document.getElementById('review-close') as HTMLButtonElement | null;

// ─── Single Readiness Strip ──────────────────────────────────────────
export const singleReadiness = document.getElementById('single-readiness') as HTMLDivElement;
export const singleReadinessPill = document.getElementById('single-readiness-pill') as HTMLSpanElement;
export const singleReadinessStatus = document.getElementById('single-readiness-status') as HTMLSpanElement;
export const singleReadinessCounts = document.getElementById('single-readiness-counts') as HTMLSpanElement;
export const singleReadinessSub = document.getElementById('single-readiness-sub') as HTMLSpanElement;
export const btnSingleReadinessReload = document.getElementById('btn-single-readiness-reload') as HTMLButtonElement;

// ─── Single Save locally + consent/reload + Obsidian note ────────────
export const saveLocalSingleCard = document.getElementById('save-local-single-card') as HTMLDivElement;
export const saveLocalSingle = document.getElementById('save-local-single') as HTMLDivElement | null;
export const saveLocalSingleButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('#save-local-single [data-save-local]')
);
export const singleMediaMdNote = document.getElementById('single-media-md-note') as HTMLParagraphElement;
export const singleMediaPermissionCard = document.getElementById('single-media-permission-card') as HTMLDivElement;
export const btnSingleMediaAllow = document.getElementById('btn-single-media-allow') as HTMLButtonElement;
export const btnSingleMediaCancel = document.getElementById('btn-single-media-cancel') as HTMLButtonElement;
export const singleMediaReloadCard = document.getElementById('single-media-reload-card') as HTMLDivElement;
export const btnSingleMediaReload = document.getElementById('btn-single-media-reload') as HTMLButtonElement;
export const btnSingleMediaReloadDismiss = document.getElementById('btn-single-media-reload-dismiss') as HTMLButtonElement;
export const singleObsidianMdNote = document.getElementById('single-obsidian-md-note') as HTMLParagraphElement;

// ─── Action buttons + status line ────────────────────────────────────
export const btnDownload = document.getElementById('btn-download') as HTMLButtonElement;
export const btnCopy = document.getElementById('btn-copy') as HTMLButtonElement;
export const btnPdf = document.getElementById('btn-pdf') as HTMLButtonElement;
export const btnObsidian = document.getElementById('btn-obsidian') as HTMLButtonElement;
export const statusEl = document.getElementById('status') as HTMLDivElement;

// ─── Single-export format selector (md + html / json / txt / csv) ─────
// Radio-style buttons in the trigger's popover menu; the active one
// (aria-checked="true") is the target the Download/Copy actions act on.
export const fmtButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('.btn-fmt')
);
export const btnFmtTrigger = document.getElementById('btn-fmt-trigger') as HTMLButtonElement;
export const fmtTriggerValue = document.getElementById('fmt-trigger-value') as HTMLSpanElement;
export const fmtMenu = document.getElementById('fmt-menu') as HTMLDivElement;

// ─── Batch Readiness Strip ───────────────────────────────────────────
export const batchReadiness = document.getElementById('batch-readiness') as HTMLDivElement;
export const batchReadinessPill = document.getElementById('batch-readiness-pill') as HTMLSpanElement;
export const batchReadinessStatus = document.getElementById('batch-readiness-status') as HTMLSpanElement;
export const batchReadinessCount = document.getElementById('batch-readiness-count') as HTMLSpanElement;
export const btnBatchResetQueue = document.getElementById('btn-batch-reset-queue') as HTMLButtonElement;
export const btnBatchReset = document.getElementById('btn-batch-reset') as HTMLButtonElement;
export const batchResetConfirm = document.getElementById('batch-reset-confirm') as HTMLDivElement;
export const batchResetConfirmText = document.getElementById('batch-reset-confirm-text') as HTMLDivElement;
export const btnBatchResetConfirm = document.getElementById('btn-batch-reset-confirm') as HTMLButtonElement;
export const btnBatchResetCancel = document.getElementById('btn-batch-reset-cancel') as HTMLButtonElement;

// ─── Batch Sources (3 primary + 2 Scroll-only) & Fetch mode ──────────
export const batchSection = document.getElementById('batch-section') as HTMLDivElement;
export const batchTabs = document.getElementById('batch-tabs') as HTMLDivElement;
export const tabBatchBookmarks = document.getElementById('tab-batch-bookmarks') as HTMLButtonElement;
export const tabBatchLikes = document.getElementById('tab-batch-likes') as HTMLButtonElement;
export const tabBatchProfile = document.getElementById('tab-batch-profile') as HTMLButtonElement;
export const tabBatchTimeline = document.getElementById('tab-batch-timeline') as HTMLButtonElement;
export const tabBatchSelection = document.getElementById('tab-batch-selection') as HTMLButtonElement;
export const batchTaskBox = document.getElementById('batch-task-box') as HTMLDivElement;
export const batchOneOffNote = document.getElementById('batch-one-off-note') as HTMLParagraphElement;
export const fetchRecent = document.getElementById('fetch-mode-recent') as HTMLButtonElement;
export const fetchResume = document.getElementById('fetch-mode-resume') as HTMLButtonElement;
export const fetchDateRangeButton = document.getElementById('fetch-mode-daterange') as HTMLButtonElement;
export const fetchModeCaption = document.getElementById('fetch-mode-caption') as HTMLParagraphElement;
export const fetchDateRange = document.getElementById('graphql-date-range') as HTMLDivElement;
export const fetchDateFrom = document.getElementById('graphql-date-from') as HTMLInputElement;
export const fetchDateTo = document.getElementById('graphql-date-to') as HTMLInputElement;
export const fetchDateClear = document.getElementById('graphql-date-clear') as HTMLButtonElement;

// ─── Collapsible 2x2 Batch Options ───────────────────────────────────
export const batchOptsBox = document.getElementById('batch-opts-box') as HTMLDivElement;
export const batchOptsTrigger = document.getElementById('batch-opts-trigger') as HTMLButtonElement;
export const batchOptsBody = document.getElementById('batch-opts-body') as HTMLDivElement;
export const batchOptionsSummary = document.getElementById('batch-options-summary') as HTMLSpanElement;
export const batchEngineSelect = document.getElementById('batch-engine') as HTMLSelectElement;
export const batchFormatSelect = document.getElementById('batch-format') as HTMLSelectElement;
export const batchOutputSelect = document.getElementById('batch-output') as HTMLSelectElement;
export const batchCsvLockNote = document.getElementById('batch-csv-lock-note') as HTMLParagraphElement;
export const batchMediaMdNote = document.getElementById('batch-media-md-note') as HTMLParagraphElement;
export const batchRepostsRow = document.getElementById('batch-reposts-row') as HTMLLabelElement;
export const chkZip = document.getElementById('chk-zip') as HTMLInputElement;

// ─── Batch Consent, Setup Checklist, Recovery Cards, & Live Dock ─────
export const batchPermissionCard = document.getElementById('batch-permission-card') as HTMLDivElement;
export const btnPermissionAllow = document.getElementById('btn-permission-allow') as HTMLButtonElement;
export const btnPermissionScroll = document.getElementById('btn-permission-scroll') as HTMLButtonElement;
export const batchMediaPermissionCard = document.getElementById('batch-media-permission-card') as HTMLDivElement;
export const btnBatchMediaAllow = document.getElementById('btn-batch-media-allow') as HTMLButtonElement;
export const btnBatchMediaCancel = document.getElementById('btn-batch-media-cancel') as HTMLButtonElement;
export const graphqlSteps = document.getElementById('graphql-steps') as HTMLDivElement;
export const graphqlChecklistTitle = document.getElementById('graphql-checklist-title') as HTMLSpanElement;
export const btnUseScroll = document.getElementById('btn-use-scroll') as HTMLButtonElement;
export const btnFixStepPage = document.getElementById('btn-fix-step-page') as HTMLButtonElement;
export const btnFixStepTweet = document.getElementById('btn-fix-step-tweet') as HTMLButtonElement;
export const graphqlStepTweetHelp = document.getElementById('graphql-step-tweet-help') as HTMLParagraphElement;
export const graphqlStepPage = document.getElementById('graphql-step-page') as HTMLDivElement;
export const graphqlStepTweet = document.getElementById('graphql-step-tweet') as HTMLDivElement;
export const batchRateLimit = document.getElementById('batch-rate-limit') as HTMLDivElement;
export const batchRateLimitTitle = document.getElementById('batch-rate-limit-title') as HTMLDivElement;
export const btnRateLimitDismiss = document.getElementById('btn-rate-limit-dismiss') as HTMLButtonElement;
export const batchExhausted = document.getElementById('batch-exhausted') as HTMLDivElement;
export const batchExhaustedTitle = document.getElementById('batch-exhausted-title') as HTMLDivElement;
export const batchExhaustedBody = document.getElementById('batch-exhausted-body') as HTMLDivElement;
export const btnExhaustedDismiss = document.getElementById('btn-exhausted-dismiss') as HTMLButtonElement;
export const floodHint = document.getElementById('flood-hint') as HTMLDivElement;
export const floodFix = document.getElementById('flood-fix') as HTMLButtonElement;
export const btnBatch = document.getElementById('btn-batch') as HTMLButtonElement;
export const btnBatchLabel = document.getElementById('btn-batch-label') as HTMLSpanElement;
export const batchProgress = document.getElementById('batch-progress') as HTMLDivElement;
export const batchBar = document.getElementById('batch-bar') as HTMLDivElement;
export const batchBarFill = document.getElementById('batch-bar-fill') as HTMLDivElement;
export const batchProgressText = document.getElementById('batch-progress-text') as HTMLSpanElement;
export const batchProgressCount = document.getElementById('batch-progress-count') as HTMLSpanElement;
export const batchProgressActions = document.getElementById('batch-progress-actions') as HTMLDivElement;
export const batchProgressNote = document.getElementById('batch-progress-note') as HTMLSpanElement;
export const batchControls = document.querySelector<HTMLElement>('.batch-controls');
export const btnBatchPause = document.getElementById('btn-batch-pause') as HTMLButtonElement;
export const btnBatchCancel = document.getElementById('btn-batch-cancel') as HTMLButtonElement;

// ─── Settings checkboxes ─────────────────────────────────────────────
export const saveLocalField = document.getElementById('save-local-field') as HTMLDivElement;
export const saveLocalSelect = document.getElementById('save-local') as HTMLSelectElement;
export const chkMetadata = document.getElementById('chk-include-metadata') as HTMLInputElement;
export const chkCloseTab = document.getElementById('chk-close-tab') as HTMLInputElement;
export const chkInlineCopies = document.getElementById('chk-inline-copies') as HTMLInputElement;
export const chkShowInline = document.getElementById('chk-show-inline') as HTMLInputElement;
export const chkInlineStats = document.getElementById('chk-inline-stats') as HTMLInputElement;
export const chkIncludeReposts = document.getElementById('chk-include-reposts') as HTMLInputElement;
export const chkObsidianFriendly = document.getElementById('chk-obsidian-friendly') as HTMLInputElement;

// ─── Settings text inputs ────────────────────────────────────────────
export const txtObsidianVault = document.getElementById('txt-obsidian-vault') as HTMLInputElement;
export const txtDownloadFolder = document.getElementById('txt-download-folder') as HTMLInputElement;
export const txtObsidianFolder = document.getElementById('txt-obsidian-folder') as HTMLInputElement;
export const txtObsidianTags = document.getElementById('txt-obsidian-tags') as HTMLInputElement;
export const txtFilenameTemplate = document.getElementById('txt-filename-template') as HTMLInputElement;

// ─── Previews + tags controls ────────────────────────────────────────
export const tagsPreview = document.getElementById('obsidian-tags-preview') as HTMLElement;
export const btnTagsReset = document.getElementById('btn-obsidian-tags-reset') as HTMLButtonElement;
export const tagsAutocomplete = document.getElementById('obsidian-tags-autocomplete') as HTMLDivElement;
export const tagsFieldContainer = document.getElementById('obsidian-tags-label') as HTMLElement;
export const filenamePreview = document.getElementById('filename-preview') as HTMLElement;
export const filenameAutocomplete = document.getElementById('filename-template-autocomplete') as HTMLDivElement;

// ─── Settings Export ledger global reset ─────────────────────────────
export const btnSettingsResetAll = document.getElementById('btn-settings-reset-all') as HTMLButtonElement;
export const settingsResetConfirm = document.getElementById('settings-reset-confirm') as HTMLDivElement;
export const btnSettingsResetConfirm = document.getElementById('btn-settings-reset-confirm') as HTMLButtonElement;
export const btnSettingsResetCancel = document.getElementById('btn-settings-reset-cancel') as HTMLButtonElement;
export const settingsResetStatus = document.getElementById('settings-reset-status') as HTMLSpanElement;

// ─── Accessible inline placeholder disclosures ───────────────────────
export const helpDisclosureToggles = Array.from(
  document.querySelectorAll<HTMLButtonElement>('button.xc-help-toggle')
).flatMap((button) => {
  const targetId = button.getAttribute('aria-controls');
  const panel = targetId ? document.getElementById(targetId) : null;
  return panel ? [{ button, panel }] : [];
});
