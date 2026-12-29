// Shared custom window event names for decoupled communication between popup modules.

export const POPUP_EVENTS = {
  batchEngineChanged: 'xclipper-batch-engine-changed',
  repostsChanged: 'xclipper-reposts-changed',
  ledgerReset: 'xclipper-ledger-reset',
  singleReloadRequest: 'xclipper-single-reload-request',
  singleReloadDone: 'xclipper-single-reload-done',
} as const;
