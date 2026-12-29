import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const { installMock, resolveBuildIdMock, detectBrowserPlatformMock, computeExecutablePathMock } =
  vi.hoisted(() => ({
    installMock: vi.fn(),
    resolveBuildIdMock: vi.fn(),
    detectBrowserPlatformMock: vi.fn(() => 'mac'),
    computeExecutablePathMock: vi.fn(
      ({
        buildId,
        platform,
        cacheDir,
      }: {
        buildId: string;
        platform: string;
        cacheDir: string;
      }) => join(cacheDir, 'chrome', `${platform}-${buildId}`, 'chrome-bin')
    ),
  }));

vi.mock('@puppeteer/browsers', () => ({
  Browser: { CHROME: 'chrome' },
  install: installMock,
  resolveBuildId: resolveBuildIdMock,
  detectBrowserPlatform: detectBrowserPlatformMock,
  computeExecutablePath: computeExecutablePathMock,
}));

// @ts-expect-error — plain ESM script without .d.ts
import {
  POPUP_VIEWS,
  captureThemeViews,
  ensureChromeBinary,
  findCachedChromeBinary,
  parseCliArgs,
} from '../scripts/popup-screenshots.mjs';

function seedCachedBuild(cacheDir: string, platform: string, buildId: string): string {
  const dir = join(cacheDir, 'chrome', `${platform}-${buildId}`);
  mkdirSync(dir, { recursive: true });
  const binPath = join(dir, 'chrome-bin');
  writeFileSync(binPath, '');
  return binPath;
}

describe('popup-screenshots CLI argument parsing', () => {
  it('parses --check, --update-browser, --themes, and locale arguments', () => {
    expect(parseCliArgs([])).toEqual({
      checkLayout: false,
      updateBrowser: false,
      themes: ['light', 'dark'],
      requestedLocales: [],
    });

    expect(parseCliArgs(['--check', '--update-browser', '--themes=dark', 'en', 'de'])).toEqual({
      checkLayout: true,
      updateBrowser: true,
      themes: ['dark'],
      requestedLocales: ['en', 'de'],
    });
  });

  it('rejects unknown flags and invalid --themes values', () => {
    expect(() => parseCliArgs(['--update-browsers'])).toThrow(/unknown option/i);
    expect(() => parseCliArgs(['--themes=sepia'])).toThrow(/--themes/i);
    expect(() => parseCliArgs(['--themes=light,sepia'])).toThrow(/--themes/i);
  });
});

describe('popup-screenshots Chrome for Testing resolution', () => {
  let cacheDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'xclipper-cft-cache-'));
    vi.clearAllMocks();
    detectBrowserPlatformMock.mockReturnValue('mac');
  });

  afterEach(() => {
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it('selects the numerically newest cached CfT build for the current platform', async () => {
    seedCachedBuild(cacheDir, 'mac', '149.0.7827.55');
    seedCachedBuild(cacheDir, 'mac', '149.0.7827.155');
    const newest = seedCachedBuild(cacheDir, 'mac', '159.0.8154.112');
    seedCachedBuild(cacheDir, 'linux', '199.0.0.1');

    const found = await findCachedChromeBinary('mac', cacheDir);
    expect(found).toBe(newest);
  });

  it('reuses a cached CfT binary without calling resolveBuildId or install', async () => {
    const cached = seedCachedBuild(cacheDir, 'mac', '159.0.8154.112');

    const resolved = await ensureChromeBinary({ cacheDir, chromePath: '' });

    expect(resolved).toBe(cached);
    expect(resolveBuildIdMock).not.toHaveBeenCalled();
    expect(installMock).not.toHaveBeenCalled();
  });

  it('downloads the latest stable build when --update-browser is set', async () => {
    seedCachedBuild(cacheDir, 'mac', '155.0.8059.84');
    resolveBuildIdMock.mockResolvedValue('160.0.9000.1');
    installMock.mockImplementation(async ({ buildId, cacheDir: dir }) => {
      seedCachedBuild(dir, 'mac', buildId);
    });

    const resolved = await ensureChromeBinary({
      updateBrowser: true,
      cacheDir,
      chromePath: '',
    });

    expect(resolveBuildIdMock).toHaveBeenCalledWith('chrome', 'mac', 'stable');
    expect(installMock).toHaveBeenCalledWith({
      browser: 'chrome',
      buildId: '160.0.9000.1',
      cacheDir,
    });
    expect(resolved).toBe(join(cacheDir, 'chrome', 'mac-160.0.9000.1', 'chrome-bin'));
  });

  it('skips install during --update-browser when the latest stable build is already cached', async () => {
    const latest = seedCachedBuild(cacheDir, 'mac', '160.0.9000.1');
    resolveBuildIdMock.mockResolvedValue('160.0.9000.1');

    const resolved = await ensureChromeBinary({
      updateBrowser: true,
      cacheDir,
      chromePath: '',
    });

    expect(resolveBuildIdMock).toHaveBeenCalledWith('chrome', 'mac', 'stable');
    expect(installMock).not.toHaveBeenCalled();
    expect(resolved).toBe(latest);
  });

  it('downloads stable CfT when the cache is empty', async () => {
    resolveBuildIdMock.mockResolvedValue('159.0.8154.112');
    installMock.mockImplementation(async ({ buildId, cacheDir: dir }) => {
      seedCachedBuild(dir, 'mac', buildId);
    });

    const resolved = await ensureChromeBinary({ cacheDir, chromePath: '' });

    expect(resolveBuildIdMock).toHaveBeenCalledWith('chrome', 'mac', 'stable');
    expect(installMock).toHaveBeenCalledTimes(1);
    expect(resolved).toBe(join(cacheDir, 'chrome', 'mac-159.0.8154.112', 'chrome-bin'));
  });

  it('honors an explicit chromePath override and fails if it does not exist', async () => {
    const customBin = join(cacheDir, 'custom-chrome');
    writeFileSync(customBin, '');

    const resolved = await ensureChromeBinary({ cacheDir, chromePath: customBin });
    expect(resolved).toBe(customBin);
    expect(resolveBuildIdMock).not.toHaveBeenCalled();

    await expect(
      ensureChromeBinary({ cacheDir, chromePath: join(cacheDir, 'missing-chrome') })
    ).rejects.toThrow(/CHROME_PATH/);
  });
});

describe('popup-screenshots per-view state isolation', () => {
  it('clears storage and reloads a clean popup before every distinct view', async () => {
    const extId = 'a'.repeat(32);
    const popupUrl = `chrome-extension://${extId}/popup.html`;
    const events: string[] = [];
    let currentUrl = 'about:blank';

    const page = {
      emulateMediaFeatures: vi.fn(async (features: Array<{ name: string; value: string }>) => {
        events.push(`theme:${features[0]?.value}`);
      }),
      url: vi.fn(() => currentUrl),
      evaluate: vi.fn(async () => {
        events.push('storage:clear');
      }),
      goto: vi.fn(async (url: string) => {
        currentUrl = url;
        events.push(`goto:${url}`);
      }),
    };

    const views = [
      {
        name: 'batch-setup',
        prepare: async () => {
          events.push('prepare:batch-setup');
        },
      },
      {
        name: 'batch-rate-limit',
        prepare: async () => {
          events.push('prepare:batch-rate-limit');
        },
      },
      {
        name: 'settings-ledger',
        prepare: async () => {
          events.push('prepare:settings-ledger');
        },
      },
    ];

    const captured: string[] = [];
    await captureThemeViews({
      page,
      extId,
      theme: 'light',
      views,
      settleMs: 0,
      captureView: async (name: string) => {
        captured.push(name);
        events.push(`capture:${name}`);
      },
    });

    expect(captured).toEqual(['batch-setup', 'batch-rate-limit', 'settings-ledger']);
    expect(events).toEqual([
      'theme:light',
      `goto:${popupUrl}`,
      'prepare:batch-setup',
      'capture:batch-setup',
      'storage:clear',
      `goto:${popupUrl}`,
      'prepare:batch-rate-limit',
      'capture:batch-rate-limit',
      'storage:clear',
      `goto:${popupUrl}`,
      'prepare:settings-ledger',
      'capture:settings-ledger',
    ]);
  });

  it('defines unique, non-empty popup views with prepare functions', () => {
    const names = POPUP_VIEWS.map((v: { name: string }) => v.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    for (const view of POPUP_VIEWS) {
      expect(typeof view.prepare).toBe('function');
    }
  });
});

const ROOT = resolve(__dirname, '..');

function extractDesignMdScreenshotViews(markdown: string): string[] {
  const startMatch = /^## 6\. Localization & Visual Verification\b/m.exec(markdown);
  if (!startMatch) return [];
  const rest = markdown.slice(startMatch.index + startMatch[0].length);
  const nextSection = /\n## /.exec(rest);
  const section = nextSection ? rest.slice(0, nextSection.index) : rest;
  const tableMatch = section.match(
    /^\|\s*View\s*\|\s*Captured state\s*\|\s*\n\|[-|\s]+\|\s*\n((?:\|[^\n]+\n?)+)/m
  );
  if (!tableMatch) return [];
  const rows = tableMatch[1].trim().split('\n');
  const views: string[] = [];
  for (const row of rows) {
    const cell = row.match(/^\|\s*`([^`]+)`\s*\|/);
    if (!cell) {
      throw new Error(`Expected backticked view name in DESIGN.md table row: ${row}`);
    }
    views.push(cell[1]);
  }
  return views;
}

describe('popup-screenshots DESIGN.md and package.json contracts', () => {
  it('keeps captured views in scripts/popup-screenshots.mjs in sync with DESIGN.md', () => {
    const designMd = readFileSync(join(ROOT, 'DESIGN.md'), 'utf8');
    const designViews = extractDesignMdScreenshotViews(designMd);
    const scriptViews = POPUP_VIEWS.map((v: { name: string }) => v.name);

    expect(designViews.length).toBeGreaterThan(0);
    expect(scriptViews).toEqual(designViews);
  });

  it('exposes screenshots:check and screenshots:smoke scripts in package.json', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['screenshots:check']).toBe(
      'npm run build && node scripts/popup-screenshots.mjs --check'
    );
    expect(pkg.scripts['screenshots:smoke']).toBe(
      'npm run build && node scripts/popup-screenshots.mjs --check en de'
    );
  });
});
