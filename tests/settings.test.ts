import { describe, it, expect, afterEach } from 'vitest';
import * as settingsMod from '../src/shared/settings';
import { loadSettings, SETTINGS_KEY, DEFAULT_SETTINGS, SECTION_IDS } from '../src/shared/settings';

// Point chrome.storage.local.get at a fixed saved object for one call.
function withSaved(saved: Record<string, unknown>): void {
  (globalThis as unknown as { chrome: { storage: { local: { get: unknown } } } }).chrome.storage.local.get = (
    _keys: unknown,
    cb: (r: Record<string, unknown>) => void
  ) => cb({ [SETTINGS_KEY]: saved });
}

const originalGet = (globalThis as unknown as { chrome: { storage: { local: { get: unknown } } } }).chrome.storage
  .local.get;

afterEach(() => {
  (globalThis as unknown as { chrome: { storage: { local: { get: unknown } } } }).chrome.storage.local.get =
    originalGet;
});

describe('loadSettings() upgrade behavior', () => {
  // The reason saveVideos is a second boolean rather than downloadImages being
  // replaced by an enum: DEFAULT_SETTINGS is spread OVER the saved partial, so
  // any key an existing user has never written takes the default. A
  // replacement key would have defaulted every current user to 'off' and
  // silently stopped saving their images.
  it('keeps local images on for a user who saved before saveVideos existed', async () => {
    withSaved({ downloadImages: true });

    const settings = await loadSettings();

    expect(settings.downloadImages).toBe(true);
    expect(settings.saveVideos).toBe(false);
  });

  it('defaults both off when nothing is saved', async () => {
    withSaved({});

    const settings = await loadSettings();

    expect(settings.downloadImages).toBe(false);
    expect(settings.saveVideos).toBe(false);
  });

  it('round-trips an explicit Media selection', async () => {
    withSaved({ downloadImages: true, saveVideos: true });

    const settings = await loadSettings();

    expect(settings.downloadImages).toBe(true);
    expect(settings.saveVideos).toBe(true);
  });

  it('ships saveVideos off by default', () => {
    expect(DEFAULT_SETTINGS.saveVideos).toBe(false);
  });
});

describe('loadSettings() accordion sections (no SECTION_MAX_OPEN cap)', () => {
  it('exposes the six redesigned Settings section IDs and removes SECTION_MAX_OPEN', () => {
    expect(SECTION_IDS).toEqual([
      'exportDefaults',
      'obsidian',
      'downloads',
      'frontmatter',
      'inline',
      'ledger',
    ]);
    expect(DEFAULT_SETTINGS.settingsSectionsOpen).toEqual(['exportDefaults', 'obsidian']);
    expect('SECTION_MAX_OPEN' in settingsMod).toBe(false);
  });

  it('preserves any number of open sections without truncating to 2', async () => {
    const allSix = ['exportDefaults', 'obsidian', 'downloads', 'frontmatter', 'inline', 'ledger'];
    withSaved({ settingsSectionsOpen: allSix });

    const settings = await loadSettings();

    expect(settings.settingsSectionsOpen).toEqual(allSix);
  });

  it('preserves legacy saved section IDs safely on upgrade', async () => {
    withSaved({ settingsSectionsOpen: ['downloads', 'obsidian', 'frontmatter', 'inline'] });

    const settings = await loadSettings();

    expect(settings.settingsSectionsOpen).toEqual(['downloads', 'obsidian', 'frontmatter', 'inline']);
  });

  it('preserves an explicit empty list and filters invalid or duplicate IDs', async () => {
    withSaved({ settingsSectionsOpen: [] });
    expect((await loadSettings()).settingsSectionsOpen).toEqual([]);

    withSaved({ settingsSectionsOpen: ['obsidian', 'unknown', 42, 'obsidian', 'ledger'] });
    expect((await loadSettings()).settingsSectionsOpen).toEqual(['obsidian', 'ledger']);
  });
});
