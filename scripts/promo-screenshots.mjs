#!/usr/bin/env node
// Capture Chrome Web Store promo tile screenshots from store/mockups/promo.html.
//
// Renders both canvases at 2× density for supersampling, then downscales
// via `sips` to the Chrome Web Store target sizes:
//   store/promo/Marquee promo tile.png  → 1400×560
//   store/promo/Small_Promo.png          →  440×280
//
// Reuses the cached Chrome for Testing binary in .puppeteer-cache/ (or downloads
// it on first run). Override with CHROME_PATH=… if needed.

import { existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';
import { ensureChromeBinary } from './popup-screenshots.mjs';

const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const PROMO_HTML = join(ROOT, 'store/mockups/promo.html');
const OUT_DIR = join(ROOT, 'store/promo');

const TILES = [
  { id: '#marquee', file: 'Marquee promo tile.png', w: 1400, h: 560 },
  { id: '#small',   file: 'Small_Promo.png',         w:  440, h: 280 },
];

const log = (...a) => console.log('[promo]', ...a);

async function main() {
  if (!existsSync(PROMO_HTML)) {
    console.error(`store/mockups/promo.html not found at ${PROMO_HTML}`);
    process.exit(1);
  }
  if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });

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

    for (const t of TILES) {
      const el = await page.$(t.id);
      if (!el) throw new Error(`element ${t.id} not found in promo.html`);

      // 2× capture lands as the @2x companion; sips downscales it to CWS size.
      const outPath = join(OUT_DIR, t.file);
      const hiPath  = outPath.replace(/\.png$/i, '@2x.png');
      await el.screenshot({ path: hiPath });

      // sips quirks: -z takes HEIGHT first then WIDTH. Forces exact dimensions,
      // does NOT preserve aspect (source is already the right ratio).
      await execFileP('sips', [
        '-z', String(t.h), String(t.w),
        hiPath, '--out', outPath,
      ]);
      log(`✓ ${t.file}  ${t.w}×${t.h}`);
      log(`✓ ${t.file.replace(/\.png$/i, '@2x.png')}  ${t.w * 2}×${t.h * 2}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
