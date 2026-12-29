// Minimal chrome-extension API shim so importing extension modules in tests
// (under both node and jsdom environments) doesn't blow up when they register
// listeners or read storage.

const noop = () => {};
const listeners = new Set<unknown>();

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    onMessage: { addListener: (fn: unknown) => listeners.add(fn) },
    onConnect: { addListener: noop },
    sendMessage: noop,
    lastError: undefined,
    id: 'test-extension',
    getURL: (path: string) => `chrome-extension://test-extension/${path}`,
  },
  storage: {
    local: {
      get: (_keys: unknown, cb: (r: Record<string, unknown>) => void) => cb({}),
      set: noop,
    },
    onChanged: { addListener: noop },
  },
  contextMenus: {
    create: noop,
    removeAll: (cb?: () => void) => cb?.(),
    onClicked: { addListener: noop },
  },
  tabs: { create: noop, query: noop, sendMessage: noop },
  i18n: { getMessage: (k: string) => k },
  downloads: { download: noop },
};

// jsdom doesn't implement scrollTo/scrollBy and logs a "Not implemented"
// warning when extractor code auto-scrolls to load more tweets. Stub them
// only when a DOM window exists so pure-Node tests run cleanly.
if (typeof window !== 'undefined') {
  window.scrollTo = noop as typeof window.scrollTo;
  window.scrollBy = noop as typeof window.scrollBy;
}
