#!/usr/bin/env node
// Capture popup.html screenshots in every locale the extension ships.
//
// Usage:
//   node scripts/popup-screenshots.mjs           # all locales in src/_locales
//   node scripts/popup-screenshots.mjs en de fa  # subset
//
// Output per locale (seven shots, plus three step-light close-ups):
//   screenshots/popup-<locale>.png            — main view (Single export)
//   screenshots/batch-<locale>.png            — Batch export view
//   screenshots/batch-settings-<locale>.png   — Batch view, Export settings expanded
//   screenshots/batch-graphql-<locale>.png    — Batch view, Auto Full engine armed
//   screenshots/graphql-steps-<locale>-<source>.png — readiness checklist,
//                                               per source (bookmarks/likes/profile)
//   screenshots/settings-dl-<locale>.png      — settings, Downloads + Inline open
//   screenshots/settings-obs-<locale>.png     — Obsidian + Frontmatter open, toggle OFF
//   screenshots/settings-obs-on-<locale>.png  — Obsidian + Frontmatter open, toggle ON
//
// We drive *the real extension* (no chrome-API stubs). System Chrome 137+ stable
// silently no-ops `--load-extension`, so we use Chrome for Testing (CfT), which
// keeps the switch enabled for automation. CfT is auto-downloaded into
// .puppeteer-cache/ on first run. Override the binary via CHROME_PATH=… if you
// already have a CfT/Chromium build elsewhere.

import { mkdir, rm, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import {
  install,
  resolveBuildId,
  detectBrowserPlatform,
  computeExecutablePath,
  Browser,
} from '@puppeteer/browsers';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = join(ROOT, 'dist');
const SRC_LOCALES = join(ROOT, 'src', '_locales');
const SHOTS = join(ROOT, 'screenshots');
const PROFILE_BASE = join(ROOT, '.tmp-puppeteer-profiles');
const CHROME_CACHE = join(ROOT, '.puppeteer-cache');

const log = (...a) => console.log('[screenshots]', ...a);
const warn = (...a) => console.warn('[screenshots]', ...a);

async function ensureChromeBinary() {
  if (process.env.CHROME_PATH) {
    const p = process.env.CHROME_PATH;
    if (!existsSync(p)) throw new Error(`CHROME_PATH does not exist: ${p}`);
    log(`Using CHROME_PATH override → ${p}`);
    return p;
  }
  const platform = detectBrowserPlatform();
  if (!platform) throw new Error('Unsupported platform for @puppeteer/browsers.');
  const buildId = await resolveBuildId(Browser.CHROME, platform, 'stable');
  const execPath = computeExecutablePath({
    browser: Browser.CHROME,
    buildId,
    cacheDir: CHROME_CACHE,
  });
  if (existsSync(execPath)) {
    log(`Chrome for Testing ${buildId} already present.`);
    return execPath;
  }
  log(`Installing Chrome for Testing ${buildId} → ${CHROME_CACHE} (one-time, ~150MB)…`);
  await install({ browser: Browser.CHROME, buildId, cacheDir: CHROME_CACHE });
  log(`Installed → ${execPath}`);
  return execPath;
}

async function listLocales() {
  const entries = await readdir(SRC_LOCALES, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

async function findExtensionId(browser, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const targets = browser.targets();
    const ext = targets.find((t) => {
      const url = t.url();
      return url.startsWith('chrome-extension://') &&
        (t.type() === 'service_worker' || url.includes('background'));
    });
    if (ext) {
      const m = ext.url().match(/^chrome-extension:\/\/([a-p]{32})\//);
      if (m) return m[1];
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  // Help the caller see what Chrome *did* load.
  const seen = browser.targets().map((t) => `${t.type()}\t${t.url()}`).join('\n  ');
  throw new Error(
    `Extension service-worker target did not appear within ${timeoutMs}ms.\n` +
      `This means --load-extension was ignored (Chrome 137+ stable disables it).\n` +
      `Targets visible to puppeteer:\n  ${seen || '(none)'}`,
  );
}

async function screenshotPopup(chromePath, locale) {
  const profile = join(PROFILE_BASE, locale);
  await rm(profile, { recursive: true, force: true });
  await mkdir(profile, { recursive: true });

  // On macOS, --lang and Local State `intl.app_locale` are both ignored — Chrome
  // resolves its UI language from CFBundlePreferredLanguages. NSUserDefaults
  // parses `-AppleLanguages "(xx)"` from argv before Chromium does, which is
  // the only command-line knob that actually flips chrome.i18n.getUILanguage().
  const chromeLocale = locale.replace(/_/g, '-');

  const args = [
    '-AppleLanguages',
    `(${chromeLocale})`,
    `--load-extension=${DIST}`,
    `--disable-extensions-except=${DIST}`,
    `--disable-features=DisableLoadExtensionCommandLineSwitch`,
    `--user-data-dir=${profile}`,
    `--lang=${chromeLocale}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=460,800',
    '--window-position=0,0',
  ];

  log(`launch ${locale} args: ${args.join(' ')}`);
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    defaultViewport: null,
    args,
  });

  try {
    const version = await browser.version();
    log(`browser: ${version}`);
    const extId = await findExtensionId(browser);
    log(`extension id: ${extId}`);

    const page = await browser.newPage();
    await page.setViewport({ width: 440, height: 800, deviceScaleFactor: 2 });
    page.on('pageerror', (err) => warn(`[popup pageerror][${locale}] ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') warn(`[popup console.error][${locale}] ${msg.text()}`);
    });

    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'networkidle0' });
    // Let i18n DOM passes + any post-load fade settle.
    await new Promise((r) => setTimeout(r, 400));

    const i18nInfo = await page.evaluate(() => ({
      uiLang: chrome.i18n.getUILanguage(),
      bidiDir: chrome.i18n.getMessage('@@bidi_dir'),
      uiLocale: chrome.i18n.getMessage('@@ui_locale'),
      sampleTagline: chrome.i18n.getMessage('tagline'),
      htmlLang: document.documentElement.getAttribute('lang'),
      htmlDir: document.documentElement.getAttribute('dir'),
    }));
    log(`popup i18n: ${JSON.stringify(i18nInfo)}`);

    await captureShot(page, join(SHOTS, `popup-${locale}.png`), locale, 'main');

    await setExportTab(page, 'batch');
    await captureShot(page, join(SHOTS, `batch-${locale}.png`), locale, 'batch');

    // Batch collapses Export settings by default (mode.ts) — expand it to show
    // the batch-only Output/Format/Include-reposts controls, then re-collapse.
    await setExportSettingsOpen(page, true);
    await captureShot(page, join(SHOTS, `batch-settings-${locale}.png`), locale, 'batch-settings');
    await setExportSettingsOpen(page, false);

    await setBatchEngine(page, 'autoFull');
    await captureShot(page, join(SHOTS, `batch-graphql-${locale}.png`), locale, 'batch-graphql');
    for (const source of ['bookmarks', 'likes', 'profile']) await captureGraphqlSteps(page, locale, source);
    await setBatchEngine(page, 'scroll');

    await openSettings(page);
    await setOpenSections(page, ['downloads', 'inline']);
    await captureShot(page, join(SHOTS, `settings-dl-${locale}.png`), locale, 'settings-dl');

    await setOpenSections(page, ['obsidian', 'frontmatter']);
    await setObsidianFriendly(page, false);
    await captureShot(page, join(SHOTS, `settings-obs-${locale}.png`), locale, 'settings-obs[off]');

    await setObsidianFriendly(page, true);
    await captureShot(page, join(SHOTS, `settings-obs-on-${locale}.png`), locale, 'settings-obs[on]');
  } finally {
    await browser.close();
  }
}

async function captureShot(page, path, locale, label) {
  await page.screenshot({ path, fullPage: true });
  log(`✓ ${locale} [${label}] → ${path}`);
}

// Flip the Obsidian-friendly toggle to a specific state and fire `change` so the
// popup's own listener runs — which is what swaps the Frontmatter field picker
// to the Obsidian variant and enables the tags template input.
async function setObsidianFriendly(page, enabled) {
  await page.evaluate((want) => {
    const cb = document.getElementById('chk-obsidian-friendly');
    if (!cb || cb.checked === want) return;
    cb.checked = want;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
  }, enabled);
  await new Promise((r) => setTimeout(r, 50));
}

// Switch the Tier-1 export mode by clicking the Single/Batch tab, so the
// popup's own listener runs (panel swap + persistence) exactly as for a user.
async function setExportTab(page, mode) {
  await page.evaluate((m) => {
    const id = m === 'batch' ? 'tab-mode-batch' : 'tab-mode-single';
    document.getElementById(id)?.click();
  }, mode);
  await new Promise((r) => setTimeout(r, 100));
}

// Expand/collapse the "Export settings" group (a plain <details>, no popup
// listener) so the batch shot can show the Output/Format/reposts controls.
async function setExportSettingsOpen(page, open) {
  await page.evaluate((want) => {
    const el = document.getElementById('export-settings');
    if (el) el.open = want;
  }, open);
  await new Promise((r) => setTimeout(r, 50));
}

// Select a batch engine ('scroll' | 'autoFull' | 'autoFast') for the screenshot.
// The real selectEngine() path calls chrome.permissions.request('webRequest'), which
// can't be granted headlessly, so we reproduce the exact DOM state that
// setBatchEngine() + applyBatchView() leave in Concept A: engine controls live
// inside #export-settings, and #graphql-steps stays hidden when ready (shown by
// captureGraphqlSteps() when prerequisites are missing).
async function setBatchEngine(page, engine = 'autoFull') {
  await page.evaluate((selectedEngine) => {
    const on = selectedEngine !== 'scroll';
    const t = (key, fallback) => chrome.i18n.getMessage(key) || fallback;
    const ENGINES = {
      scroll: {
        id: 'engine-scroll',
        label: ['engine_scroll', 'Scroll'],
        caption: ['engine_caption_scroll', 'You scroll and choose what loads. Saves full threads and articles.'],
      },
      autoFull: {
        id: 'engine-auto-full',
        label: ['engine_auto_full', 'Auto Full'],
        caption: ['engine_caption_auto_full', 'No scrolling. Fetches posts with full threads and articles.'],
      },
      autoFast: {
        id: 'engine-auto-fast',
        label: ['engine_auto_fast', 'Auto Fast'],
        caption: ['engine_caption_auto_fast', 'No scrolling. Skips thread expansion for larger, faster exports. Articles and replies to others still expand.'],
      },
    };
    for (const [key, entry] of Object.entries(ENGINES)) {
      document.getElementById(entry.id)?.classList.toggle('active', key === selectedEngine);
    }
    const active = ENGINES[selectedEngine];
    const cap = document.getElementById('batch-mode-caption');
    if (cap) cap.textContent = t(active.caption[0], active.caption[1]);
    document.getElementById('fetch-mode')?.classList.toggle('hidden', !on);
    document.getElementById('graphql-date-range')?.classList.add('hidden');
    // Calm ready state hides #graphql-steps; captureGraphqlSteps() reveals it for missing states.
    document.getElementById('graphql-steps')?.classList.add('hidden');
    const summary = document.getElementById('batch-options-summary');
    if (summary) {
      const label = t(active.label[0], active.label[1]);
      summary.textContent = on ? `${label} · ${t('fetch_mode_recent', 'Recent')} · .md · ${t('batch_out_separate', 'One per post')}` : `${label} · .md · ${t('batch_out_separate', 'One per post')}`;
    }
  }, engine);
  await new Promise((r) => setTimeout(r, 50));
}

// Close-up of the actionable readiness checklist with one source's Page label
// in its "missing" state.
async function captureGraphqlSteps(page, locale, source) {
  const wrapped = await page.evaluate((src) => {
    const steps = document.getElementById('graphql-steps');
    steps?.classList.remove('hidden', 'running');
    steps?.querySelector('.checklist-head')?.classList.remove('hidden');
    document.getElementById('graphql-step-page')?.classList.remove('hidden');
    document.getElementById('graphql-step-tweet')?.classList.remove('hidden');
    const pageEl = document.getElementById('graphql-step-page');
    const tweetEl = document.getElementById('graphql-step-tweet');
    const label = pageEl?.querySelector('.graphql-step-label');
    if (label) label.textContent = chrome.i18n.getMessage(`graphql_step_page_${src}`) || label.textContent;
    if (pageEl) pageEl.dataset.state = 'missing';
    if (tweetEl) tweetEl.dataset.state = 'ready';
    const labels = [...document.querySelectorAll('#graphql-step-page .graphql-step-label, #graphql-step-tweet .graphql-step-label')];
    const oneLine = Math.min(...labels.map((l) => l.getBoundingClientRect().height));
    return labels.filter((l) => l.getBoundingClientRect().height > oneLine * 1.5).map((l) => l.textContent);
  }, source);
  if (wrapped.length) warn(`${locale} [graphql-steps ${source}] labels wrap: ${wrapped.join(' · ')}`);
  const el = await page.$('#graphql-steps');
  const box = await el.boundingBox();
  if (!box) {
    warn(`${locale} [graphql-steps ${source}] skipped — element hidden`);
    return;
  }
  await page.screenshot({
    path: join(SHOTS, `graphql-steps-${locale}-${source}.png`),
    clip: { x: box.x - 8, y: box.y - 6, width: box.width + 16, height: box.height + 12 },
  });
  log(`✓ ${locale} [graphql-steps ${source}]`);
}

async function openSettings(page) {
  // Idempotent: if the settings view is already visible the click is harmless
  // because btn-settings hides itself when settings opens.
  await page.evaluate(() => {
    const btn = document.getElementById('btn-settings');
    if (btn && !btn.classList.contains('hidden')) btn.click();
  });
  // The settings view doesn't animate, but give the toggle one frame.
  await new Promise((r) => setTimeout(r, 50));
}

// Drive the collapsible sections by dispatching real `toggle` events. The
// popup's own listener then runs reconcileSections + persistAll, so we end up
// with the exact same state a clicking user would produce — invariants and all.
async function setOpenSections(page, wantedInOrder) {
  await page.evaluate((wanted) => {
    const all = ['downloads', 'obsidian', 'frontmatter', 'inline'];
    const get = (id) => document.querySelector(`details[data-section-id="${id}"]`);
    // Close anything not wanted first so we don't exceed the open cap mid-flight.
    for (const id of all) {
      const el = get(id);
      if (el && el.open && !wanted.includes(id)) {
        el.open = false;
        el.dispatchEvent(new Event('toggle'));
      }
    }
    // Open wanted sections in the requested order. Re-toggling an already-open
    // section is a no-op in the listener (`if (sectionsSyncing) return`-style
    // guard not needed here — opening an open <details> doesn't fire toggle).
    for (const id of wanted) {
      const el = get(id);
      if (el && !el.open) {
        el.open = true;
        el.dispatchEvent(new Event('toggle'));
      }
    }
  }, wantedInOrder);
  await new Promise((r) => setTimeout(r, 50));
}

async function main() {
  if (!existsSync(DIST)) {
    console.error('dist/ missing — run `npm run build` first.');
    process.exit(1);
  }
  await mkdir(SHOTS, { recursive: true });
  await mkdir(PROFILE_BASE, { recursive: true });

  const chromePath = await ensureChromeBinary();

  const requested = process.argv.slice(2);
  const locales = requested.length > 0 ? requested : await listLocales();
  log(`Capturing ${locales.length} locale(s): ${locales.join(', ')}`);

  let failures = 0;
  for (const locale of locales) {
    try {
      await screenshotPopup(chromePath, locale);
    } catch (err) {
      failures += 1;
      console.error(`✗ ${locale}: ${err.message}`);
    }
  }

  await rm(PROFILE_BASE, { recursive: true, force: true });
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
