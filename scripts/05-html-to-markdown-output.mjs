#!/usr/bin/env node
// Capture Chrome Web Store markdown promo tile screenshot from store/mockups/05-html-to-markdown-output.html.
//
// Renders the canvas at 2× density for supersampling, then downscales
// via `sips` to the Chrome Web Store target size:
//   assets/05-html-to-markdown-output.png  → 1280×800
//
// Reuses the cached Chrome for Testing binary in .puppeteer-cache/ (or downloads
// it on first run). Override with CHROME_PATH=… if needed.

import { existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';
import { ensureChromeBinary } from './popup-screenshots.mjs';

const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const PROMO_HTML = join(ROOT, 'store/mockups/05-html-to-markdown-output.html');
const OUT_FILE = join(ROOT, 'assets/05-html-to-markdown-output.png');
const HI_FILE  = join(ROOT, 'assets/05-html-to-markdown-output@2x.png');

const TARGET = { id: '#marquee', w: 1280, h: 800 };

const log = (...a) => console.log('[markdown-promo]', ...a);

async function main() {
  if (!existsSync(PROMO_HTML)) {
    console.error(`store/mockups/05-html-to-markdown-output.html not found at ${PROMO_HTML}`);
    process.exit(1);
  }

  const chromePath = await ensureChromeBinary();
  const browser = await puppeteer.launch({
    executablePath: chromePath, headless: 'new',
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 2 });
    await page.goto(`file://${PROMO_HTML}`, { waitUntil: 'networkidle0' });
    // Let layout, fonts, and any post-load paints settle before screenshotting.
    await new Promise((r) => setTimeout(r, 300));

    const el = await page.$(TARGET.id);
    if (!el) throw new Error(`element ${TARGET.id} not found in 05-html-to-markdown-output.html`);

    // 2× capture lands as the @2x companion; sips downscales it to CWS size.
    await el.screenshot({ path: HI_FILE, omitBackground: false });

    // sips quirks: -z takes HEIGHT first then WIDTH. Forces exact dimensions,
    // does NOT preserve aspect (source is already the right ratio).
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

main().catch((err) => { console.error(err); process.exit(1); });
