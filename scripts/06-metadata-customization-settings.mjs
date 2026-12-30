#!/usr/bin/env node
// Capture the 1280×800 "Settings & full popup overview" Chrome Web Store /
// Firefox Add-ons screenshot directly from the real built extension (dist/).
//
// Launches Chrome for Testing with dist/ loaded, captures 4 live English light
// views of the real v2.9 popup (Single, Batch with Options expanded, Settings
// Obsidian + Frontmatter, Settings Downloads + Inline), and composes them into:
//   assets/06-metadata-customization-settings.png     (1280×800)
//   assets/06-metadata-customization-settings@2x.png  (2560×1600, gitignored)
//
// Requires dist/ to exist (`npm run build` first).

import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';
import { ensureChromeBinary } from './popup-screenshots.mjs';

const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = join(ROOT, 'dist');
const PROFILE = join(tmpdir(), 'xclipper-store-06');
const OUT_FILE = join(ROOT, 'assets/06-metadata-customization-settings.png');
const HI_FILE = join(ROOT, 'assets/06-metadata-customization-settings@2x.png');
const POPUP_WIDTH = 416;
const TARGET = { w: 1280, h: 800 };

const log = (...a) => console.log('[06-settings]', ...a);

async function findExtensionId(browser) {
  const swTarget = await browser.waitForTarget(
    (t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'),
    { timeout: 15000 }
  );
  return new URL(swTarget.url()).hostname;
}

async function resetAndLoadPopup(page, origin) {
  if (page.url().startsWith(origin)) {
    await page.evaluate(() => new Promise((r) => chrome.storage.local.clear(r)));
  }
  await page.setViewport({ width: POPUP_WIDTH, height: 200, deviceScaleFactor: 2 });
  await page.goto(`${origin}popup.html`, { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 180));
}

async function capturePopupPngBase64(page) {
  const buf = await page.screenshot({ fullPage: true });
  return `data:image/png;base64,${Buffer.from(buf).toString('base64')}`;
}

async function captureLivePopups(chromePath) {
  await rm(PROFILE, { recursive: true, force: true });
  await mkdir(PROFILE, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    defaultViewport: null,
    args: [
      '-AppleLanguages',
      '(en)',
      `--load-extension=${DIST}`,
      `--disable-extensions-except=${DIST}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      `--user-data-dir=${PROFILE}`,
      '--lang=en',
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${POPUP_WIDTH + 24},900`,
      '--window-position=0,0',
    ],
  });

  try {
    const extId = await findExtensionId(browser);
    const origin = `chrome-extension://${extId}/`;
    const page = await browser.newPage();
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);

    // 1. Single export — ready thread state
    await resetAndLoadPopup(page, origin);
    await page.evaluate(() => {
      const pill = document.getElementById('single-readiness-pill');
      const status = document.getElementById('single-readiness-status');
      const counts = document.getElementById('single-readiness-counts');
      const sub = document.getElementById('single-readiness-sub');
      const reloadBtn = document.getElementById('btn-single-readiness-reload');
      if (pill) pill.className = 'xc-status-pill';
      if (status) status.textContent = 'Thread ready';
      if (counts) {
        counts.textContent = '14 posts · 2 media';
        counts.classList.remove('hidden');
      }
      if (sub) {
        sub.textContent = '@author — How to build local-first research archives';
        sub.classList.remove('is-muted');
      }
      reloadBtn?.classList.add('hidden');
      for (const id of ['btn-download', 'btn-copy', 'btn-pdf', 'btn-obsidian', 'btn-fmt-trigger']) {
        const el = document.getElementById(id);
        if (el instanceof HTMLButtonElement) el.disabled = false;
      }
    });
    await new Promise((r) => setTimeout(r, 80));
    const singleDataUrl = await capturePopupPngBase64(page);
    log('✓ captured Single view');

    // 2. Batch export — Backfill + Options expanded with Auto Fast
    await resetAndLoadPopup(page, origin);
    await page.evaluate(() => {
      document.getElementById('tab-mode-batch')?.click();
    });
    await new Promise((r) => setTimeout(r, 120));
    await page.evaluate(() => {
      const trigger = document.getElementById('batch-opts-trigger');
      const box = document.getElementById('batch-opts-box');
      if (!box?.classList.contains('is-open')) trigger?.click();

      const status = document.getElementById('batch-readiness-status');
      const count = document.getElementById('batch-readiness-count');
      const resetBtn = document.getElementById('btn-batch-reset');
      const engine = document.getElementById('batch-engine');
      const saveLocal = document.getElementById('save-local');
      const recentBtn = document.getElementById('fetch-mode-recent');
      const resumeBtn = document.getElementById('fetch-mode-resume');
      const dateBtn = document.getElementById('fetch-mode-daterange');
      const caption = document.getElementById('fetch-mode-caption');
      const btnBatch = document.getElementById('btn-batch');
      const btnBatchLabel = document.getElementById('btn-batch-label');

      if (status) status.textContent = 'Bookmarks · Backfill';
      if (count) count.textContent = '412 archived';
      resetBtn?.classList.remove('hidden');
      if (engine instanceof HTMLSelectElement) engine.value = 'autoFast';
      if (saveLocal instanceof HTMLSelectElement) saveLocal.value = 'media';

      for (const b of [recentBtn, resumeBtn, dateBtn]) {
        if (b instanceof HTMLButtonElement) {
          b.disabled = false;
          b.removeAttribute('aria-disabled');
          b.removeAttribute('data-tooltip');
          b.classList.remove('active');
          b.setAttribute('aria-pressed', 'false');
        }
      }
      if (resumeBtn) {
        resumeBtn.classList.add('active');
        resumeBtn.setAttribute('aria-pressed', 'true');
      }
      if (caption) {
        caption.textContent =
          'Continues through older posts from where your last Backfill stopped.';
      }
      if (btnBatch instanceof HTMLButtonElement) btnBatch.disabled = false;
      if (btnBatchLabel) btnBatchLabel.textContent = 'Backfill Bookmarks';

      // Allow the popup container to grow smoothly so the Options grid & dock both show cleanly.
      const container = document.querySelector('.popup-container');
      if (container instanceof HTMLElement) container.style.maxHeight = 'none';
    });
    await new Promise((r) => setTimeout(r, 80));
    const batchDataUrl = await capturePopupPngBase64(page);
    log('✓ captured Batch + Options view');

    // 3. Settings top — Obsidian (enabled) + Frontmatter fields
    await resetAndLoadPopup(page, origin);
    await page.evaluate(() => {
      document.getElementById('btn-settings')?.click();
    });
    await new Promise((r) => setTimeout(r, 120));
    await page.evaluate(() => {
      const obsToggle = document.getElementById('chk-obsidian-friendly');
      if (obsToggle instanceof HTMLInputElement && !obsToggle.checked) {
        obsToggle.click();
      }
      const openIds = new Set(['obsidian', 'frontmatter']);
      for (const d of document.querySelectorAll('#view-settings details[data-section-id]')) {
        d.open = openIds.has(d.getAttribute('data-section-id'));
      }
      const container = document.querySelector('.popup-container');
      const settingsBody = document.getElementById('view-settings');
      if (container instanceof HTMLElement) container.style.maxHeight = 'none';
      if (settingsBody instanceof HTMLElement) {
        settingsBody.style.maxHeight = 'none';
        settingsBody.style.overflow = 'visible';
      }
      // Hide drawers below frontmatter and above obsidian to keep the showcase tight & focused.
      for (const id of ['exportDefaults', 'downloads', 'inline', 'ledger']) {
        const el = document.querySelector(`#view-settings details[data-section-id="${id}"]`);
        if (el instanceof HTMLElement) el.style.display = 'none';
      }
      // Remove help paragraphs inside Settings so every field & toggle fits unclipped.
      for (const p of document.querySelectorAll('#view-settings .xc-setting-help')) {
        if (p instanceof HTMLElement) p.style.display = 'none';
      }
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await new Promise((r) => setTimeout(r, 100));
    const settingsObsidianDataUrl = await capturePopupPngBase64(page);
    log('✓ captured Settings (Obsidian + Frontmatter) view');

    // 4. Settings bottom — Downloads + Inline button & context menu
    await resetAndLoadPopup(page, origin);
    await page.evaluate(() => {
      document.getElementById('btn-settings')?.click();
    });
    await new Promise((r) => setTimeout(r, 120));
    await page.evaluate(() => {
      const inlineToggle = document.getElementById('chk-show-inline');
      if (inlineToggle instanceof HTMLInputElement && !inlineToggle.checked) {
        inlineToggle.click();
      }
      const openIds = new Set(['downloads', 'inline']);
      for (const d of document.querySelectorAll('#view-settings details[data-section-id]')) {
        d.open = openIds.has(d.getAttribute('data-section-id'));
      }
      const container = document.querySelector('.popup-container');
      const settingsBody = document.getElementById('view-settings');
      if (container instanceof HTMLElement) container.style.maxHeight = 'none';
      if (settingsBody instanceof HTMLElement) {
        settingsBody.style.maxHeight = 'none';
        settingsBody.style.overflow = 'visible';
      }
      for (const id of ['exportDefaults', 'obsidian', 'frontmatter', 'ledger']) {
        const el = document.querySelector(`#view-settings details[data-section-id="${id}"]`);
        if (el instanceof HTMLElement) el.style.display = 'none';
      }
      for (const p of document.querySelectorAll('#view-settings .xc-setting-help')) {
        if (p instanceof HTMLElement) p.style.display = 'none';
      }
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await new Promise((r) => setTimeout(r, 100));
    const settingsDownloadsDataUrl = await capturePopupPngBase64(page);
    log('✓ captured Settings (Downloads + Inline) view');

    return {
      singleDataUrl,
      batchDataUrl,
      settingsObsidianDataUrl,
      settingsDownloadsDataUrl,
    };
  } finally {
    await browser.close();
    await rm(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function buildCollageHtml({
  singleDataUrl,
  batchDataUrl,
  settingsObsidianDataUrl,
  settingsDownloadsDataUrl,
}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>XClipper — Popup & Settings Overview</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    margin: 0;
    padding: 0;
    background: #eef2f6;
  }
  .canvas {
    width: 1280px;
    height: 800px;
    background: #eef2f6;
    background-image:
      radial-gradient(1200px 600px at 50% -120px, #ffffff 0%, rgba(255,255,255,0) 60%),
      radial-gradient(800px 500px at 110% 110%, #e2ebf5 0%, rgba(226,235,245,0) 60%);
    padding: 22px 30px;
    display: grid;
    grid-template-columns: 400px 410px 1fr;
    gap: 24px;
    align-items: center;
    overflow: hidden;
  }
  .col {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    height: 100%;
    min-height: 0;
    gap: 14px;
  }
  .shot-frame {
    width: 100%;
    border-radius: 14px;
    overflow: hidden;
    border: 1px solid rgba(23, 34, 51, 0.10);
    box-shadow:
      0 2px 6px rgba(15, 23, 42, 0.06),
      0 22px 48px -18px rgba(15, 23, 42, 0.24);
    background: #f6f7f5;
    flex-shrink: 0;
  }
  .shot-frame img {
    display: block;
    width: 100%;
    height: auto;
  }
  .col-settings {
    justify-content: center;
    gap: 14px;
  }
  .col-settings .shot-frame {
    width: var(--settings-w, 260px);
    max-width: 100%;
    flex-shrink: 0;
  }
  .col-settings .shot-frame img {
    width: 100%;
    height: auto;
  }
</style>
</head>
<body>
  <div class="canvas" id="collage">
    <div class="col">
      <div class="shot-frame">
        <img src="${singleDataUrl}" alt="Single export popup" />
      </div>
    </div>
    <div class="col">
      <div class="shot-frame">
        <img src="${batchDataUrl}" alt="Batch export popup" />
      </div>
    </div>
    <div class="col col-settings" id="col-settings">
      <div class="shot-frame top">
        <img id="img-settings-top" src="${settingsObsidianDataUrl}" alt="Obsidian and frontmatter settings" />
      </div>
      <div class="shot-frame bottom">
        <img id="img-settings-bottom" src="${settingsDownloadsDataUrl}" alt="Downloads and inline button settings" />
      </div>
    </div>
  </div>
  <script>
    window.fitSettingsColumn = () => {
      const col = document.getElementById('col-settings');
      const topImg = document.getElementById('img-settings-top');
      const botImg = document.getElementById('img-settings-bottom');
      if (!col || !topImg || !botImg) return;
      const maxW = col.clientWidth;
      const maxH = col.clientHeight - 14 - 4; // 14px gap + 4px border allowance
      const sumAspect = (topImg.naturalHeight / topImg.naturalWidth) + (botImg.naturalHeight / botImg.naturalWidth);
      const fitW = Math.floor(Math.min(maxW, maxH / sumAspect));
      col.style.setProperty('--settings-w', fitW + 'px');
    };
  </script>
</body>
</html>`;
}

async function main() {
  if (!existsSync(DIST)) {
    console.error('dist/ missing — run `npm run build` first.');
    process.exit(1);
  }

  const chromePath = await ensureChromeBinary();
  const captures = await captureLivePopups(chromePath);

  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: TARGET.w, height: TARGET.h, deviceScaleFactor: 2 });
    await page.setContent(buildCollageHtml(captures), { waitUntil: 'load' });
    await page.evaluate(() => window.fitSettingsColumn?.());
    await new Promise((r) => setTimeout(r, 200));

    const el = await page.$('#collage');
    if (!el) throw new Error('#collage element not found');
    await el.screenshot({ path: HI_FILE, omitBackground: false });

    await execFileP('sips', [
      '-z', String(TARGET.h), String(TARGET.w),
      HI_FILE, '--out', OUT_FILE,
    ]);
    log(`✓ ${OUT_FILE}  ${TARGET.w}×${TARGET.h}`);
    log(`✓ ${HI_FILE}  ${TARGET.w * 2}×${TARGET.h * 2}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
