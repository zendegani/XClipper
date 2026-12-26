// Shared element references for the popup. Resolved once at module load — the
// popup script runs after the document is parsed, so getElementById is safe
// here. Both the settings form and the action flows import from this module so
// neither owns the DOM lookups.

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

// ─── Batch export (bookmarks) ────────────────────────────────────────
export const btnBatch = document.getElementById('btn-batch') as HTMLButtonElement;
export const btnBatchLabel = document.getElementById('btn-batch-label') as HTMLSpanElement;
export const batchProgress = document.getElementById('batch-progress') as HTMLDivElement;
export const batchBarFill = document.getElementById('batch-bar-fill') as HTMLDivElement;
export const batchProgressText = document.getElementById('batch-progress-text') as HTMLSpanElement;
export const batchProgressNote = document.getElementById('batch-progress-note') as HTMLSpanElement;
export const btnBatchPause = document.getElementById('btn-batch-pause') as HTMLButtonElement;
export const btnBatchCancel = document.getElementById('btn-batch-cancel') as HTMLButtonElement;
export const batchDedupRow = document.getElementById('batch-dedup-row') as HTMLDivElement;
export const batchDedupText = document.getElementById('batch-dedup-text') as HTMLSpanElement;
export const btnBatchReset = document.getElementById('btn-batch-reset') as HTMLButtonElement;
export const btnBatchResetQueue = document.getElementById('btn-batch-reset-queue') as HTMLButtonElement;
export const batchResetConfirm = document.getElementById('batch-reset-confirm') as HTMLDivElement;
export const batchResetConfirmText = document.getElementById('batch-reset-confirm-text') as HTMLSpanElement;
export const btnBatchResetConfirm = document.getElementById('btn-batch-reset-confirm') as HTMLButtonElement;
export const btnBatchResetCancel = document.getElementById('btn-batch-reset-cancel') as HTMLButtonElement;
export const batchFormatControls = document.getElementById('batch-format-controls') as HTMLDivElement;
export const batchFormatSelect = document.getElementById('batch-format') as HTMLSelectElement;
export const outSeparate = document.getElementById('out-separate') as HTMLInputElement;
export const outBoth = document.getElementById('out-both') as HTMLInputElement;
export const outCombined = document.getElementById('out-combined') as HTMLInputElement;
export const chkZip = document.getElementById('chk-zip') as HTMLInputElement;
export const zipToggle = document.getElementById('zip-toggle') as HTMLLabelElement;
export const tabBatchBookmarks = document.getElementById('tab-batch-bookmarks') as HTMLButtonElement;
export const tabBatchProfile = document.getElementById('tab-batch-profile') as HTMLButtonElement;
export const tabBatchSelection = document.getElementById('tab-batch-selection') as HTMLButtonElement;
export const tabBatchLikes = document.getElementById('tab-batch-likes') as HTMLButtonElement;
export const tabBatchTimeline = document.getElementById('tab-batch-timeline') as HTMLButtonElement;
export const batchScrollHint = document.getElementById('batch-scroll-hint') as HTMLDivElement;
export const batchScrollHintText = document.getElementById('batch-scroll-hint-text') as HTMLSpanElement;
export const btnSwitchScrollSource = document.getElementById('btn-switch-scroll-source') as HTMLButtonElement;
export const batchRepostsRow = document.getElementById('batch-reposts-row') as HTMLDivElement;
export const batchOptionsSummary = document.getElementById('batch-options-summary') as HTMLSpanElement;
export const exportSettingsTitle = document.getElementById('export-settings-title') as HTMLSpanElement;
export const batchOutputHeading = document.getElementById('batch-output-heading') as HTMLDivElement;
export const batchZipLockNote = document.getElementById('batch-zip-lock-note') as HTMLParagraphElement;
export const batchCsvLockNote = document.getElementById('batch-csv-lock-note') as HTMLParagraphElement;

// ─── Batch engine and GraphQL fetch controls (ADR 0003) ───────────────────────────────────────────
export const viewMain = document.getElementById('view-main') as HTMLElement;
export const batchEngineField = document.getElementById('batch-mode-field') as HTMLDivElement;
export const batchEngineSelector = document.getElementById('batch-mode') as HTMLDivElement;
export const batchEngineCaption = document.getElementById('batch-mode-caption') as HTMLParagraphElement;
export const batchEngineInfo = document.getElementById('batch-mode-info') as HTMLButtonElement;
export const batchEngineInfoPanel = document.getElementById('batch-mode-info-panel') as HTMLDivElement;
export const engineManual = document.getElementById('mode-manual') as HTMLButtonElement;
export const engineAuto = document.getElementById('mode-auto') as HTMLButtonElement;
export const engineSuper = document.getElementById('mode-super') as HTMLButtonElement;
export const batchRunSummary = document.getElementById('batch-run-summary') as HTMLParagraphElement;
export const floodHint = document.getElementById('flood-hint') as HTMLDivElement;
export const floodFix = document.getElementById('flood-fix') as HTMLButtonElement;
export const fetchDateRange = document.getElementById('fast-date-range') as HTMLDivElement;
export const fetchDateFrom = document.getElementById('fast-date-from') as HTMLInputElement;
export const fetchDateTo = document.getElementById('fast-date-to') as HTMLInputElement;
export const fetchDateClear = document.getElementById('fast-date-clear') as HTMLButtonElement;
export const fetchModeSelector = document.getElementById('fast-paginate') as HTMLDivElement;
export const fetchRecent = document.getElementById('fast-paginate-recent') as HTMLButtonElement;
export const fetchResume = document.getElementById('fast-paginate-resume') as HTMLButtonElement;
export const fetchDateRangeButton = document.getElementById('fast-paginate-daterange') as HTMLButtonElement;
export const fetchModeCaption = document.getElementById('fast-paginate-caption') as HTMLParagraphElement;
export const graphqlSteps = document.getElementById('fast-steps') as HTMLDivElement;
export const graphqlChecklistTitle = document.getElementById('fast-checklist-title') as HTMLSpanElement;
export const btnUseScroll = document.getElementById('btn-use-scroll') as HTMLButtonElement;
export const btnFixStepPage = document.getElementById('btn-fix-step-page') as HTMLButtonElement;
export const btnFixStepTweet = document.getElementById('btn-fix-step-tweet') as HTMLButtonElement;
export const fastStepTweetHelp = document.getElementById('fast-step-tweet-help') as HTMLParagraphElement;
export const fastRunSteps = document.getElementById('fast-run-steps') as HTMLDivElement;
export const graphqlStepPage = document.getElementById('fast-step-page') as HTMLDivElement;
export const graphqlStepTweet = document.getElementById('fast-step-tweet') as HTMLDivElement;
export const graphqlStepFetch = document.getElementById('fast-step-fetch') as HTMLSpanElement;
export const graphqlStepExpand = document.getElementById('fast-step-expand') as HTMLSpanElement;
export const batchRateLimit = document.getElementById('batch-rate-limit') as HTMLDivElement;
export const batchRateLimitTitle = document.getElementById('batch-rate-limit-title') as HTMLDivElement;
export const btnRateLimitResume = document.getElementById('btn-rate-limit-resume') as HTMLButtonElement;
export const btnRateLimitDismiss = document.getElementById('btn-rate-limit-dismiss') as HTMLButtonElement;
export const batchSection = document.getElementById('batch-section') as HTMLDivElement;

// ─── Settings checkboxes ─────────────────────────────────────────────
export const saveLocalField = document.getElementById('save-local-field') as HTMLDivElement;
export const saveLocalOff = document.getElementById('save-local-off') as HTMLInputElement;
export const saveLocalImages = document.getElementById('save-local-images') as HTMLInputElement;
export const saveLocalMedia = document.getElementById('save-local-media') as HTMLInputElement;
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
export const tagsFieldLabel = document.getElementById('obsidian-tags-label') as HTMLLabelElement;
export const filenamePreview = document.getElementById('filename-preview') as HTMLElement;
export const filenameAutocomplete = document.getElementById('filename-template-autocomplete') as HTMLDivElement;
