// Optional browser permission needed to observe X's own GraphQL auth headers
// (used by Auto Full/Auto Fast batch engines and single-export video/full-text
// resolution). Shared by popup permission prompts and the background GraphQL
// client so origins and permission names cannot drift.
export const X_ACCESS_PERMISSION: chrome.permissions.Permissions = {
  permissions: ['webRequest'],
  origins: ['*://x.com/*', '*://api.x.com/*'],
};
