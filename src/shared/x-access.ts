// Optional browser permission needed to observe X's own GraphQL auth headers
// (used by Auto Full/Auto Fast batch engines and single-export video/full-text
// resolution). Shared by popup permission prompts and the background GraphQL
// client so origins and permission names cannot drift.
export const X_ACCESS_PERMISSION: chrome.permissions.Permissions = {
  permissions: ['webRequest'],
  origins: ['*://x.com/*', '*://api.x.com/*'],
};

// Session-only chrome.storage.session keys written by x-graphql-client and
// observed by the popup readiness UI so the step lights update immediately.
export const SESSION_AUTH_KEY = 'graphqlAuth';
export const SESSION_TEMPLATES_KEY = 'graphqlTemplates';
