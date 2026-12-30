#!/usr/bin/env node
// Capture a Chrome Web Store promo screenshot from any store/mockups/*.html file.
//
// Usage:
//   node scripts/store-screenshot.mjs <html-file> [output-png] [--selector sel] [--width W] [--height H]
//
// Defaults:
//   output   → assets/<basename-without-ext>.png
//   selector → .canvas  (falls back to full-page if not found)
//   width    → 1280
//   height   → 800
//
// Renders at 2× density for supersampling, then downscales via `sips`
// to the target size.
//
// Reuses the cached Chrome for Testing binary in .puppeteer-cache/ (or downloads
// it on first run). Override with CHROME_PATH=… if needed.

import { existsSync } from 'node:fs';
import { resolve, dirname, join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import { ensureChromeBinary } from './popup-screenshots.mjs';

const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const log = (...a) => console.log('[store-screenshot]', ...a);

// ── CLI args ────────────────────────────────────────────────────────
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    selector: { type: 'string', short: 's', default: '.canvas' },
    width:    { type: 'string', short: 'w', default: '1280' },
    height:   { type: 'string', short: 'h', default: '800' },
  },
});

const htmlRel = positionals[0];
if (!htmlRel) {
  console.error('Usage: store-screenshot.mjs <html-file> [output-png] [--selector .canvas] [--width 1280] [--height 800]');
  process.exit(1);
}

const htmlFile = resolve(ROOT, htmlRel);
if (!existsSync(htmlFile)) {
  console.error(`HTML file not found: ${htmlFile}`);
  process.exit(1);
}

const defaultOut = join(ROOT, 'assets', basename(htmlFile, extname(htmlFile)) + '.png');
const outFile    = positionals[1] ? resolve(ROOT, positionals[1]) : defaultOut;
const hiFile     = outFile.replace(/\.png$/i, '@2x.png');
const selector   = values.selector;
const targetW    = Number(values.width);
const targetH    = Number(values.height);

// ── Main ────────────────────────────────────────────────────────────
async function main() {
  log(`HTML  : ${htmlFile}`);
  log(`Output: ${outFile}`);
  log(`Size  : ${targetW}×${targetH}  selector: "${selector}"`);

  const chromePath = await ensureChromeBinary();
  const browser = await puppeteer.launch({
    executablePath: chromePath, headless: 'new',
  });

  try {
    const page = await browser.newPage();
    // Render at 2× for supersampling.
    await page.setViewport({
      width: targetW, height: targetH, deviceScaleFactor: 2,
    });
    await page.goto(`file://${htmlFile}`, { waitUntil: 'networkidle0' });
    // Let layout, fonts, and any post-load paints settle.
    await new Promise((r) => setTimeout(r, 400));

    // 2× capture lands as the @2x companion; sips downscales it to CWS size.
    const el = await page.$(selector);
    if (el) {
      log(`Capturing element "${selector}"`);
      await el.screenshot({ path: hiFile, omitBackground: false });
    } else {
      log(`Selector "${selector}" not found — capturing full page`);
      await page.screenshot({ path: hiFile, fullPage: false });
    }

    // sips quirks: -z takes HEIGHT first then WIDTH.
    await execFileP('sips', [
      '-z', String(targetH), String(targetW),
      hiFile, '--out', outFile,
    ]);
    log(`✓ ${outFile}  ${targetW}×${targetH}`);
    log(`✓ ${hiFile}  ${targetW * 2}×${targetH * 2}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
