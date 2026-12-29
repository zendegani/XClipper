#!/usr/bin/env node
// Capture popup.html screenshots in every locale the extension ships, in both
// light and dark themes (prefers-color-scheme), and run automated layout checks
// for horizontal overflow, edge clipping, text truncation, and label collisions.
//
// Usage:
//   node scripts/popup-screenshots.mjs                   # all locales, light + dark
//   node scripts/popup-screenshots.mjs en de ja          # subset of locales
//   node scripts/popup-screenshots.mjs --check           # exit 1 on any layout issue
//   node scripts/popup-screenshots.mjs --themes=dark en  # dark theme only for en
//   node scripts/popup-screenshots.mjs --update-browser  # fetch latest stable CfT build
//
// Output per (locale, theme):
//   screenshots/single-<locale>-<theme>.png          — Single view (Ready state, Option D trio dock)
//   screenshots/batch-<locale>-<theme>.png           — Batch view (collapsed Options summary)
//   screenshots/batch-options-<locale>-<theme>.png   — Batch view (expanded 2×2 Options grid)
//   screenshots/batch-setup-<locale>-<theme>.png     — Batch view (Auto Full setup checklist)
//   screenshots/batch-rate-limit-<locale>-<theme>.png — Batch view (Rate limit recovery card)
//   screenshots/batch-progress-<locale>-<theme>.png  — Batch view (Live Progress Card with phase)
//   screenshots/settings-<locale>-<theme>.png        — Settings (Export defaults + Obsidian)
//   screenshots/settings-ledger-<locale>-<theme>.png — Settings (Inline + Export ledger)
//
// We drive *the real extension* (no chrome-API stubs). System Chrome 137+ stable
// silently no-ops `--load-extension`, so we use Chrome for Testing (CfT), which
// keeps the switch enabled for automation. CfT is auto-downloaded into
// .puppeteer-cache/ on first run (or reused from local cache if offline).
// Override the binary via CHROME_PATH=… if you already have a CfT/Chromium build.

import { mkdir, rm, readdir } from 'node:fs/promises';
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
const POPUP_WIDTH = 416;

const log = (...a) => console.log('[screenshots]', ...a);
const warn = (...a) => console.warn('[screenshots]', ...a);

export async function findCachedChromeBinary(platform, cacheDir = CHROME_CACHE) {
  const chromeDir = join(cacheDir, 'chrome');
  if (!existsSync(chromeDir)) return null;
  const prefix = `${platform}-`;
  const entries = (await readdir(chromeDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && e.name.startsWith(prefix))
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const dir of entries) {
    const buildId = dir.slice(prefix.length);
    const candidate = computeExecutablePath({
      browser: Browser.CHROME,
      buildId,
      platform,
      cacheDir,
    });
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function ensureChromeBinary({
  updateBrowser = false,
  chromePath = process.env.CHROME_PATH,
  cacheDir = CHROME_CACHE,
} = {}) {
  if (chromePath) {
    if (!existsSync(chromePath)) throw new Error(`CHROME_PATH does not exist: ${chromePath}`);
    log(`Using CHROME_PATH override → ${chromePath}`);
    return chromePath;
  }
  const platform = detectBrowserPlatform();
  if (!platform) throw new Error('Unsupported platform for @puppeteer/browsers.');
  if (!updateBrowser) {
    const cached = await findCachedChromeBinary(platform, cacheDir);
    if (cached) {
      log(`Using cached Chrome for Testing binary → ${cached}`);
      return cached;
    }
  }
  const buildId = await resolveBuildId(Browser.CHROME, platform, 'stable');
  const execPath = computeExecutablePath({
    browser: Browser.CHROME,
    buildId,
    platform,
    cacheDir,
  });
  if (existsSync(execPath)) {
    log(`Chrome for Testing ${buildId} already present.`);
    return execPath;
  }
  log(`Installing Chrome for Testing ${buildId} → ${cacheDir} (one-time, ~150MB)…`);
  await install({ browser: Browser.CHROME, buildId, cacheDir });
  log(`Installed → ${execPath}`);
  return execPath;
}

export function parseCliArgs(rawArgs) {
  let checkLayout = false;
  let updateBrowser = false;
  let themes = ['light', 'dark'];
  const requestedLocales = [];

  for (const arg of rawArgs) {
    if (arg === '--check') {
      checkLayout = true;
    } else if (arg === '--update-browser') {
      updateBrowser = true;
    } else if (arg.startsWith('--themes=')) {
      const tokens = arg
        .slice('--themes='.length)
        .split(',')
        .filter((t) => t.length > 0);
      if (tokens.length === 0 || tokens.some((t) => t !== 'light' && t !== 'dark')) {
        throw new Error('Invalid --themes value. Expected light, dark, or light,dark.');
      }
      themes = [...new Set(tokens)];
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      requestedLocales.push(arg);
    }
  }

  return { checkLayout, updateBrowser, themes, requestedLocales };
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
      return (
        url.startsWith('chrome-extension://') &&
        (t.type() === 'service_worker' || url.includes('background'))
      );
    });
    if (ext) {
      const m = ext.url().match(/^chrome-extension:\/\/([a-p]{32})\//);
      if (m) return m[1];
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const seen = browser.targets().map((t) => `${t.type()}\t${t.url()}`).join('\n  ');
  throw new Error(
    `Extension service-worker target did not appear within ${timeoutMs}ms.\n` +
      `This means --load-extension was ignored (Chrome 137+ stable disables it).\n` +
      `Targets visible to puppeteer:\n  ${seen || '(none)'}`
  );
}

async function auditLayout(page, tag) {
  const issues = await page.evaluate((maxW) => {
    const found = [];
    const isVisible = (el) => {
      if (!el || !(el instanceof HTMLElement)) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    if (document.documentElement.scrollWidth > maxW + 1) {
      found.push(`documentElement.scrollWidth=${document.documentElement.scrollWidth} > ${maxW}`);
    }
    if (document.body.scrollWidth > maxW + 1) {
      found.push(`body.scrollWidth=${document.body.scrollWidth} > ${maxW}`);
    }

    const edgeTargets = document.querySelectorAll(
      'button, select, input, a, .xc-status-pill, .xc-stamp, .xc-opts-summary, .xc-progress-count'
    );
    for (const el of edgeTargets) {
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.right > maxW + 1 || rect.left < -1) {
        const id = el.id || el.className || el.tagName;
        found.push(`edge clip [${id}]: left=${Math.round(rect.left)} right=${Math.round(rect.right)}`);
      }
    }

    const labelTargets = document.querySelectorAll(
      '.xc-mode-tab, .xc-src-btn span, .xc-pill-btn, .xc-seg-btn, .xc-trio-copy .btn-label, .xc-trio-dl .btn-label, .xc-sec-btn .btn-label, .xc-batch-cta .btn-label, .xc-inline-reset, .xc-link-btn'
    );
    for (const el of labelTargets) {
      if (!isVisible(el)) continue;
      if (el.scrollWidth > el.clientWidth + 1.5) {
        found.push(
          `text clipped ["${el.textContent?.trim()}"]: scrollWidth=${Math.round(el.scrollWidth)} > clientWidth=${Math.round(el.clientWidth)}`
        );
      }
    }

    for (const pill of document.querySelectorAll('.xc-status-pill')) {
      if (!isVisible(pill)) continue;
      const rect = pill.getBoundingClientRect();
      if (rect.height > 22) {
        found.push(`readiness pill wrapped ["${pill.textContent?.trim()}"]: height=${Math.round(rect.height)}px`);
      }
    }

    const rowSelectors = [
      '.xc-header-top',
      '.xc-readiness-line1',
      '.xc-readiness-line2',
      '.xc-src-secondary',
      '.xc-pair-row',
      '.xc-opts-trigger',
      '.xc-progress-top',
      '.xc-progress-foot',
    ];
    for (const sel of rowSelectors) {
      for (const row of document.querySelectorAll(sel)) {
        if (!isVisible(row)) continue;
        const kids = [...row.children].filter(isVisible);
        for (let i = 0; i < kids.length - 1; i++) {
          const a = kids[i].getBoundingClientRect();
          const b = kids[i + 1].getBoundingClientRect();
          const sameLine = Math.abs(a.top - b.top) < Math.min(a.height, b.height);
          if (sameLine && a.right > b.left + 1) {
            found.push(
              `overlap in ${sel}: "${kids[i].textContent?.trim()}" (${Math.round(a.right)}) > "${kids[i + 1].textContent?.trim()}" (${Math.round(b.left)})`
            );
          }
        }
      }
    }

    return found;
  }, POPUP_WIDTH);

  if (issues.length > 0) {
    warn(`LAYOUT [${tag}]:\n  - ${issues.join('\n  - ')}`);
  }
  return issues.map((msg) => `[${tag}] ${msg}`);
}

async function setExportTab(page, mode) {
  await page.evaluate((m) => {
    const id = m === 'batch' ? 'tab-mode-batch' : 'tab-mode-single';
    document.getElementById(id)?.click();
  }, mode);
  await new Promise((r) => setTimeout(r, 100));
}

// Populate Single view into a realistic active-thread ready state (using the
// active locale's real chrome.i18n strings) so we exercise enabled trio buttons,
// Readiness Strip counts, and secondary delivery cards in every locale.
async function setSingleReadyPreview(page) {
  await page.evaluate(() => {
    const t = (key, fallback, subs) => chrome.i18n.getMessage(key, subs) || fallback;
    const pill = document.getElementById('single-readiness-pill');
    const status = document.getElementById('single-readiness-status');
    const counts = document.getElementById('single-readiness-counts');
    const sub = document.getElementById('single-readiness-sub');
    const reloadBtn = document.getElementById('btn-single-readiness-reload');
    if (pill) pill.className = 'xc-status-pill';
    if (status) status.textContent = t('single_status_thread_ready', 'Active thread · Ready');
    if (counts) {
      const posts = t('single_count_posts', '14 posts', ['14']);
      const media = t('single_count_media', '2 media', ['2']);
      counts.textContent = `${posts} · ${media}`;
      counts.classList.remove('hidden');
    }
    if (sub) {
      sub.textContent = '@xclipper — Archival Index Slip thread capture preview';
      sub.classList.remove('is-muted');
    }
    reloadBtn?.classList.add('hidden');
    for (const id of ['btn-download', 'btn-copy', 'btn-pdf', 'btn-obsidian', 'btn-fmt-trigger']) {
      const el = document.getElementById(id);
      if (el instanceof HTMLButtonElement) el.disabled = false;
    }
  });
  await new Promise((r) => setTimeout(r, 60));
}

async function setBatchOptionsOpen(page, open) {
  await page.evaluate((want) => {
    const trigger = document.getElementById('batch-opts-trigger');
    const box = document.getElementById('batch-opts-box');
    const isOpen = box?.classList.contains('is-open');
    if (Boolean(isOpen) !== want) trigger?.click();
  }, open);
  await new Promise((r) => setTimeout(r, 80));
}

// Show the redesigned Auto Full missing-steps checklist (without calling
// chrome.permissions.request, which cannot be granted headlessly).
async function setBatchSetupChecklistPreview(page, show) {
  await page.evaluate((want) => {
    const t = (key, fallback, subs) => chrome.i18n.getMessage(key, subs) || fallback;
    const steps = document.getElementById('graphql-steps');
    const title = document.getElementById('graphql-checklist-title');
    const stepPage = document.getElementById('graphql-step-page');
    const stepTweet = document.getElementById('graphql-step-tweet');
    const summary = document.getElementById('batch-options-summary');
    const engineSelect = document.getElementById('batch-engine');
    const fetchResume = document.getElementById('fetch-mode-resume');
    const fetchDateRange = document.getElementById('fetch-mode-daterange');
    const caption = document.getElementById('fetch-mode-caption');
    const btnBatch = document.getElementById('btn-batch');
    const btnBatchLabel = document.getElementById('btn-batch-label');

    if (!want) {
      steps?.classList.add('hidden');
      if (engineSelect instanceof HTMLSelectElement) engineSelect.value = 'scroll';
      if (fetchResume instanceof HTMLButtonElement) fetchResume.disabled = true;
      if (fetchDateRange instanceof HTMLButtonElement) fetchDateRange.disabled = true;
      if (summary) {
        summary.textContent = `${t('engine_scroll', 'Scroll')} · .md · ${t('batch_out_separate', 'One per post')} · ${t('opt_save_local_off', 'Off')}`;
      }
      if (caption) {
        caption.textContent = t(
          'batch_scroll_catchup_caption',
          'Exports newest loaded posts down to your Export ledger. Backfill and Date range require Auto Full or Auto Fast.'
        );
      }
      if (btnBatch instanceof HTMLButtonElement) btnBatch.disabled = false;
      if (btnBatchLabel) {
        btnBatchLabel.textContent = t(
          'btn_batch_cta_catchup',
          `Catch up ${t('batch_tab_bookmarks', 'Bookmarks')}`,
          [t('batch_tab_bookmarks', 'Bookmarks')]
        );
      }
      return;
    }

    const engineName = t('engine_auto_full', 'Auto Full');
    if (engineSelect instanceof HTMLSelectElement) engineSelect.value = 'autoFull';
    if (fetchResume instanceof HTMLButtonElement) fetchResume.disabled = false;
    if (fetchDateRange instanceof HTMLButtonElement) fetchDateRange.disabled = false;
    if (caption) {
      caption.textContent = t(
        'graphql_caption_recent',
        'Exports newest posts down to the first one already in your Export ledger.'
      );
    }
    if (summary) {
      summary.textContent = `${engineName} · .md · ${t('batch_out_separate', 'One per post')} · ${t('opt_save_local_off', 'Off')}`;
    }
    if (title) {
      title.textContent = t('batch_checklist_two', `2 quick steps for ${engineName}`, [engineName]);
    }
    const pageLabel = stepPage?.querySelector('.graphql-step-label');
    if (pageLabel) pageLabel.textContent = t('graphql_step_page_bookmarks', 'Reload bookmarks tab');
    if (stepPage) {
      stepPage.dataset.state = 'missing';
      stepPage.classList.remove('hidden');
    }
    if (stepTweet) {
      stepTweet.dataset.state = 'missing';
      stepTweet.classList.remove('hidden');
    }
    steps?.classList.remove('hidden');
    if (btnBatch instanceof HTMLButtonElement) btnBatch.disabled = true;
    if (btnBatchLabel) btnBatchLabel.textContent = t('batch_complete_steps', 'Complete steps above to export');
  }, show);
  await new Promise((r) => setTimeout(r, 80));
}

// Show the Batch Rate limit recovery card with Readiness Strip in warn state.
async function setBatchRateLimitPreview(page, show) {
  await page.evaluate((want) => {
    const t = (key, fallback, subs) => chrome.i18n.getMessage(key, subs) || fallback;
    const card = document.getElementById('batch-rate-limit');
    const title = document.getElementById('batch-rate-limit-title');
    const pill = document.getElementById('batch-readiness-pill');
    const status = document.getElementById('batch-readiness-status');
    const bookmarks = t('batch_tab_bookmarks', 'Bookmarks');

    if (!want) {
      card?.classList.add('hidden');
      if (pill) pill.className = 'xc-status-pill';
      if (status) status.textContent = `${bookmarks} · ${t('fetch_mode_recent', 'Catch-up')}`;
      return;
    }

    if (pill) pill.className = 'xc-status-pill is-warn';
    if (status) status.textContent = `${bookmarks} · ${t('batch_state_rate_limit', 'Rate limit')}`;
    if (title) {
      title.textContent = t(
        'batch_rate_limit_title',
        'Stopped for X rate limit — 42 exported',
        ['42']
      );
    }
    card?.classList.remove('hidden');
  }, show);
  await new Promise((r) => setTimeout(r, 80));
}

// Show the Batch live Progress Card with localized source + active GraphQL phase.
async function setBatchProgressPreview(page, show) {
  await page.evaluate((want) => {
    const t = (key, fallback, subs) => chrome.i18n.getMessage(key, subs) || fallback;
    const progress = document.getElementById('batch-progress');
    const progressText = document.getElementById('batch-progress-text');
    const progressCount = document.getElementById('batch-progress-count');
    const bar = document.getElementById('batch-bar');
    const barFill = document.getElementById('batch-bar-fill');
    const actions = document.getElementById('batch-progress-actions');
    const pauseBtn = document.getElementById('btn-batch-pause');
    const cancelBtn = document.getElementById('btn-batch-cancel');
    const btnBatch = document.getElementById('btn-batch');
    const pill = document.getElementById('batch-readiness-pill');
    const status = document.getElementById('batch-readiness-status');
    const resetBtn = document.getElementById('btn-batch-reset');
    const bookmarks = t('batch_tab_bookmarks', 'Bookmarks');

    if (!want) {
      progress?.classList.add('hidden');
      btnBatch?.classList.remove('hidden');
      if (pill) pill.className = 'xc-status-pill';
      if (status) status.textContent = `${bookmarks} · ${t('fetch_mode_recent', 'Catch-up')}`;
      return;
    }

    if (pill) pill.className = 'xc-status-pill is-run';
    if (status) status.textContent = `${bookmarks} · ${t('batch_state_running', 'Running')}`;
    if (resetBtn instanceof HTMLButtonElement) resetBtn.disabled = true;
    btnBatch?.classList.add('hidden');
    if (progress) {
      progress.classList.remove('hidden', 'is-error');
      progress.setAttribute('role', 'status');
    }
    if (progressText) {
      const phase = t('batch_phase_expanding_threads', 'Expanding threads & articles…');
      progressText.textContent = `${bookmarks} · ${phase}`;
    }
    if (progressCount) {
      progressCount.textContent = '84 / 136';
      progressCount.classList.remove('hidden');
    }
    if (bar) {
      bar.classList.remove('hidden', 'indeterminate', 'is-paused');
    }
    if (barFill) {
      barFill.classList.remove('is-paused');
      barFill.style.transform = 'scaleX(0.6176)';
    }
    actions?.classList.remove('hidden');
    pauseBtn?.classList.add('hidden');
    cancelBtn?.classList.remove('hidden');
  }, show);
  await new Promise((r) => setTimeout(r, 80));
}

async function openSettings(page, open) {
  await page.evaluate((want) => {
    const viewSettings = document.getElementById('view-settings');
    const isOpen = viewSettings && !viewSettings.classList.contains('hidden');
    if (want && !isOpen) document.getElementById('btn-settings')?.click();
    if (!want && isOpen) document.getElementById('btn-back')?.click();
  }, open);
  await new Promise((r) => setTimeout(r, 80));
}

async function setOpenSections(page, wanted, scrollToBottom = false) {
  await page.evaluate(({ ids, toBottom }) => {
    const all = ['exportDefaults', 'obsidian', 'downloads', 'frontmatter', 'inline', 'ledger'];
    for (const id of all) {
      const el = document.querySelector(`details[data-section-id="${id}"]`);
      if (!(el instanceof HTMLDetailsElement)) continue;
      const shouldOpen = ids.includes(id);
      if (el.open !== shouldOpen) {
        el.open = shouldOpen;
        el.dispatchEvent(new Event('toggle'));
      }
    }
    const body = document.getElementById('view-settings');
    if (body) body.scrollTop = toBottom ? body.scrollHeight : 0;
  }, { ids: wanted, toBottom: scrollToBottom });
  await new Promise((r) => setTimeout(r, 60));
}

async function screenshotLocale(chromePath, locale, themes, allIssues) {
  const profile = join(PROFILE_BASE, locale);
  await rm(profile, { recursive: true, force: true });
  await mkdir(profile, { recursive: true });

  // On macOS, --lang and Local State `intl.app_locale` are both ignored — Chrome
  // resolves its UI language from CFBundlePreferredLanguages. NSUserDefaults
  // parses `-AppleLanguages "(xx)"` from argv before Chromium does.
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
    `--window-size=${POPUP_WIDTH + 24},800`,
    '--window-position=0,0',
  ];

  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    defaultViewport: null,
    args,
  });

  try {
    const extId = await findExtensionId(browser);
    const page = await browser.newPage();
    await page.setViewport({ width: POPUP_WIDTH, height: 200, deviceScaleFactor: 2 });
    page.on('pageerror', (err) => warn(`[popup pageerror][${locale}] ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') warn(`[popup console.error][${locale}] ${msg.text()}`);
    });

    for (const theme of themes) {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
      await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'networkidle0' });
      await new Promise((r) => setTimeout(r, 350));

      if (theme === themes[0]) {
        const i18nInfo = await page.evaluate(() => ({
          uiLang: chrome.i18n.getUILanguage(),
          uiLocale: chrome.i18n.getMessage('@@ui_locale'),
          htmlLang: document.documentElement.getAttribute('lang'),
          downloadLabel: chrome.i18n.getMessage('btn_download'),
        }));
        log(`popup i18n [${locale}]: ${JSON.stringify(i18nInfo)}`);
      }

      const capture = async (name) => {
        const path = join(SHOTS, `${name}-${locale}-${theme}.png`);
        const issues = await auditLayout(page, `${locale}/${theme}/${name}`);
        allIssues.push(...issues);
        await page.screenshot({ path, fullPage: true });
        log(`✓ ${locale} [${theme}/${name}] → ${path}`);
      };

      // 1. Single view (active thread ready state)
      await setExportTab(page, 'single');
      await setSingleReadyPreview(page);
      await capture('single');

      // 2. Batch view — collapsed Options
      await setExportTab(page, 'batch');
      await setBatchOptionsOpen(page, false);
      await capture('batch');

      // 3. Batch view — expanded 2×2 Options grid
      await setBatchOptionsOpen(page, true);
      await capture('batch-options');
      await setBatchOptionsOpen(page, false);

      // 4. Batch view — Auto Full setup checklist
      await setBatchSetupChecklistPreview(page, true);
      await capture('batch-setup');
      await setBatchSetupChecklistPreview(page, false);

      // 5. Batch view — Rate limit recovery card
      await setBatchRateLimitPreview(page, true);
      await capture('batch-rate-limit');
      await setBatchRateLimitPreview(page, false);

      // 6. Batch view — Live Progress Card (active Auto Full phase)
      await setBatchProgressPreview(page, true);
      await capture('batch-progress');
      await setBatchProgressPreview(page, false);

      // 7. Settings — Export defaults + Obsidian
      await openSettings(page, true);
      await setOpenSections(page, ['exportDefaults', 'obsidian'], false);
      await capture('settings');

      // 8. Settings — Inline + Export ledger (scrolled so Export ledger is in view)
      await setOpenSections(page, ['inline', 'ledger'], true);
      await capture('settings-ledger');
      await openSettings(page, false);
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  if (!existsSync(DIST)) {
    console.error('dist/ missing — run `npm run build` first.');
    process.exit(1);
  }
  await mkdir(SHOTS, { recursive: true });
  await mkdir(PROFILE_BASE, { recursive: true });

  const { checkLayout, updateBrowser, themes, requestedLocales } = parseCliArgs(
    process.argv.slice(2)
  );

  const chromePath = await ensureChromeBinary({ updateBrowser });
  const locales = requestedLocales.length > 0 ? requestedLocales : await listLocales();
  log(`Capturing ${locales.length} locale(s) × ${themes.length} theme(s): ${locales.join(', ')} [${themes.join(', ')}]`);

  const allIssues = [];
  let failures = 0;
  for (const locale of locales) {
    try {
      await screenshotLocale(chromePath, locale, themes, allIssues);
    } catch (err) {
      failures += 1;
      console.error(`✗ ${locale}: ${err.message}`);
    }
  }

  await rm(PROFILE_BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

  if (allIssues.length > 0) {
    console.error(`\nFound ${allIssues.length} layout issue(s):`);
    for (const issue of allIssues) console.error(`  - ${issue}`);
    if (checkLayout) process.exit(1);
  } else {
    log('✓ Zero clipping, overflow, or label collisions detected across all captures.');
  }

  if (failures > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
