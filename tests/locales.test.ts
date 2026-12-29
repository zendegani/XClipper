import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
// @ts-expect-error — plain ESM utility script without .d.ts
import { findDeadLocaleKeys } from '../scripts/find-dead-locale-keys.mjs';

interface LocaleEntry {
  message: string;
  placeholders?: Record<string, { content: string }>;
}

type LocaleBundle = Record<string, LocaleEntry>;

const ROOT = resolve(__dirname, '..');
const LOCALES_DIR = join(ROOT, 'src', '_locales');
const SHIPPED_LOCALES = ['en', 'de', 'es', 'fr', 'ja', 'zh_CN'] as const;
type ShippedLocale = (typeof SHIPPED_LOCALES)[number];

function loadLocale(locale: ShippedLocale): LocaleBundle {
  const path = join(LOCALES_DIR, locale, 'messages.json');
  return JSON.parse(readFileSync(path, 'utf8')) as LocaleBundle;
}

const bundles: Record<ShippedLocale, LocaleBundle> = {
  en: loadLocale('en'),
  de: loadLocale('de'),
  es: loadLocale('es'),
  fr: loadLocale('fr'),
  ja: loadLocale('ja'),
  zh_CN: loadLocale('zh_CN'),
};

function placeholderTokens(message: string): string[] {
  const matches = message.match(/\$[A-Z0-9_]+\$/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('shipped locale bundles contract', () => {
  it('ships exactly the 6 expected locales', () => {
    const dirs = readdirSync(LOCALES_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(dirs).toEqual([...SHIPPED_LOCALES].sort());
  });

  it('maintains 100% key parity across all 6 locales against en', () => {
    const enKeys = Object.keys(bundles.en).sort();
    for (const locale of SHIPPED_LOCALES) {
      if (locale === 'en') continue;
      const keys = Object.keys(bundles[locale]).sort();
      const missing = enKeys.filter((k) => !(k in bundles[locale]));
      const extra = keys.filter((k) => !(k in bundles.en));
      expect({ locale, missing, extra }).toEqual({ locale, missing: [], extra: [] });
    }
  });

  it('has non-empty trimmed messages for every key in every locale', () => {
    const empty: string[] = [];
    for (const locale of SHIPPED_LOCALES) {
      for (const [key, entry] of Object.entries(bundles[locale])) {
        if (typeof entry?.message !== 'string' || entry.message.trim().length === 0) {
          empty.push(`${locale}:${key}`);
        }
      }
    }
    expect(empty).toEqual([]);
  });

  it('preserves placeholder definitions and tokens identically across all locales', () => {
    const mismatches: string[] = [];
    for (const [key, enEntry] of Object.entries(bundles.en)) {
      const enTokens = placeholderTokens(enEntry.message);
      const enPlaceholders = enEntry.placeholders ?? null;
      for (const locale of SHIPPED_LOCALES) {
        const entry = bundles[locale][key];
        if (!entry) continue;
        const tokens = placeholderTokens(entry.message);
        if (JSON.stringify(tokens) !== JSON.stringify(enTokens)) {
          mismatches.push(`${locale}:${key} tokens ${JSON.stringify(tokens)} !== ${JSON.stringify(enTokens)}`);
        }
        const placeholders = entry.placeholders ?? null;
        if (JSON.stringify(placeholders) !== JSON.stringify(enPlaceholders)) {
          mismatches.push(
            `${locale}:${key} placeholders ${JSON.stringify(placeholders)} !== ${JSON.stringify(enPlaceholders)}`
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('respects Chrome Web Store length limits for extensionName (<=75) and extensionDescription (<=132)', () => {
    const violations: string[] = [];
    for (const locale of SHIPPED_LOCALES) {
      const nameLen = [...bundles[locale].extensionName.message].length;
      const descLen = [...bundles[locale].extensionDescription.message].length;
      if (nameLen > 75) violations.push(`${locale}:extensionName is ${nameLen} chars (>75)`);
      if (descLen > 132) violations.push(`${locale}:extensionDescription is ${descLen} chars (>132)`);
    }
    expect(violations).toEqual([]);
  });

  it('has zero dead locale keys in en/messages.json', () => {
    const { dead } = findDeadLocaleKeys(ROOT) as { dead: string[] };
    expect(dead).toEqual([]);
  });

  it('defines every data-i18n* attribute in popup.html and every static getMessage literal in src/', () => {
    const srcDir = join(ROOT, 'src');
    const enKeys = new Set(Object.keys(bundles.en));
    const missing: string[] = [];

    const scanExts = new Set(['.ts', '.html', '.json', '.mjs', '.js']);
    const files: string[] = [];
    (function walk(dir: string): void {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '_locales') walk(p);
        } else if (scanExts.has(extname(entry.name))) {
          files.push(p);
        }
      }
    })(srcDir);

    const record = (file: string, kind: string, key: string): void => {
      if (key.startsWith('@@')) return; // Chrome predefined built-in messages (e.g. @@ui_locale)
      if (!enKeys.has(key)) missing.push(`${relative(ROOT, file)} (${kind}): "${key}"`);
    };

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      if (file.endsWith('.html')) {
        for (const m of content.matchAll(/\bdata-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
          record(file, 'data-i18n*', m[1]);
        }
      }
      if (file.endsWith('manifest.json')) {
        for (const m of content.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
          record(file, '__MSG__', m[1]);
        }
      }
      if (file.endsWith('.ts') || file.endsWith('.js') || file.endsWith('.mjs')) {
        const code = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        for (const m of code.matchAll(/chrome\.i18n\.getMessage\(\s*(['"])([^'"]+)\1/g)) {
          record(file, 'chrome.i18n.getMessage', m[2]);
        }
        // Also cover thin local wrappers around chrome.i18n.getMessage (`t()`, `msg()`, `msgWith()`, `localize()`)
        if (code.includes('chrome.i18n.getMessage')) {
          const wrappers = [
            { name: 't', decl: /\bconst\s+t\s*=/ },
            { name: 'msg', decl: /\bconst\s+msg\s*=/ },
            { name: 'msgWith', decl: /\bconst\s+msgWith\s*=/ },
            { name: 'localize', decl: /\b(?:function|const)\s+localize\b/ },
          ];
          for (const { name, decl } of wrappers) {
            if (!decl.test(code)) continue;
            const callRe = new RegExp(`(?<![.\\w])${name}\\(\\s*(['"])([^'"]+)\\1`, 'g');
            for (const m of code.matchAll(callRe)) {
              record(file, `${name}()`, m[2]);
            }
          }
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('pairs every translatable static title and aria-label in src/popup/popup.html with data-i18n-*', () => {
    const popupHtml = readFileSync(join(ROOT, 'src', 'popup', 'popup.html'), 'utf8');
    // Explicit allowlist strictly for non-translatable brand names and URLs.
    const NON_TRANSLATABLE_BRAND_LABELS = new Set(['x-clipper.vercel.app', 'GitHub']);

    const unlocalized: string[] = [];
    for (const tagMatch of popupHtml.matchAll(/<[a-z][a-z0-9-]*\b[^>]*>/gi)) {
      const tag = tagMatch[0];
      const id = tag.match(/\bid="([^"]+)"/)?.[1];
      const tagName = tag.match(/^<([a-z][a-z0-9-]*)/i)?.[1] ?? 'element';
      const label = id ? `<${tagName}#${id}>` : `<${tagName}>`;

      const title = tag.match(/(?<![-\w])title="([^"]*)"/)?.[1];
      if (title !== undefined && !NON_TRANSLATABLE_BRAND_LABELS.has(title)) {
        const i18nTitle = tag.match(/(?<![-\w])data-i18n-title="([^"]+)"/)?.[1];
        if (!i18nTitle) unlocalized.push(`${label} title="${title}" missing data-i18n-title`);
      }

      const ariaLabel = tag.match(/(?<![-\w])aria-label="([^"]*)"/)?.[1];
      if (ariaLabel !== undefined && !NON_TRANSLATABLE_BRAND_LABELS.has(ariaLabel)) {
        const i18nAria = tag.match(/(?<![-\w])data-i18n-aria-label="([^"]+)"/)?.[1];
        if (!i18nAria) unlocalized.push(`${label} aria-label="${ariaLabel}" missing data-i18n-aria-label`);
      }
    }

    expect(unlocalized).toEqual([]);
  });
});

describe('glossary alignment and retired-term guards', () => {
  type LocaleRule = { label: string; pattern: RegExp; allowKeys?: Set<string> };

  function findRuleHits(locale: ShippedLocale, rules: LocaleRule[]): string[] {
    const hits: string[] = [];
    for (const [key, entry] of Object.entries(bundles[locale])) {
      for (const rule of rules) {
        if (rule.allowKeys?.has(key)) continue;
        if (rule.pattern.test(entry.message)) {
          hits.push(`${locale}:${key} matched "${rule.label}" → "${entry.message}"`);
        }
      }
    }
    return hits;
  }

  // Retired English terms forbidden across every shipped locale.
  // Exception: `batch_resume` is Scroll pause/resume playback, not a Fetch mode.
  const UNIVERSAL_RETIRED: LocaleRule[] = [
    { label: 'Recent (retired Fetch mode)', pattern: /\bRecent\b/i },
    { label: 'Resume (retired Fetch mode)', pattern: /\bResume\b/i, allowKeys: new Set(['batch_resume']) },
    { label: 'Manual (retired Batch engine)', pattern: /\bManual\b/i },
    { label: 'Super / Super Fast (retired Batch engine)', pattern: /\bSuper(?:\s+Fast)?\b/i },
    { label: 'soft rate limit / soft block', pattern: /\bsoft\s+(?:rate\s+limit|block)\b/i },
    { label: 'Fetch engine', pattern: /\bFetch\s+engine\b/i },
    { label: 'Scope', pattern: /\bScope\b/i },
    { label: 'Reset history', pattern: /\bReset\s+history\b/i },
    { label: 'Fast Batch', pattern: /\bFast\s+Batch\b/i },
    { label: 'combined file', pattern: /\bcombined\s+file\b/i },
  ];

  it('purges all retired English glossary terms across all 6 locales', () => {
    const hits = SHIPPED_LOCALES.flatMap((locale) => findRuleHits(locale, UNIVERSAL_RETIRED));
    expect(hits).toEqual([]);
  });

  it('enforces English-specific Glossary terms and forbids Standard and History', () => {
    const en = bundles.en;
    expect(en.engine_scroll.message).toBe('Scroll');
    expect(en.engine_auto_full.message).toBe('Auto Full');
    expect(en.engine_auto_fast.message).toBe('Auto Fast');
    expect(en.batch_mode.message).toBe('Batch engine');
    expect(en.fetch_mode.message).toBe('Fetch mode');
    expect(en.fetch_mode_recent.message).toBe('Catch-up');
    expect(en.fetch_mode_resume.message).toBe('Backfill');
    expect(en.fetch_mode_date_range.message).toBe('Date range');
    expect(en.batch_output.message).toBe('Files');
    expect(en.batch_out_separate.message).toBe('One per post');
    expect(en.batch_out_combined.message).toBe('One for all');
    expect(en.batch_out_both.message).toBe('Both');
    expect(en.group_export_ledger.message).toBe('Export ledger');

    expect(
      findRuleHits('en', [
        { label: 'retired Standard', pattern: /\bStandard\b/i },
        { label: 'retired History', pattern: /\bHistory\b/i },
      ])
    ).toEqual([]);
  });

  it('enforces German register (du, never Sie) and Glossary consistency', () => {
    expect(
      findRuleHits('de', [
        { label: 'formal Sie register', pattern: /\b(?:Sie|Ihnen|Ihr(?:e[mnrs]?)?)\b/ },
        { label: 'Scrollen engine variant', pattern: /\bScrollen\b/ },
        { label: 'retired Verlauf / Historie', pattern: /\b(?:Verlauf|Historie)\b/i },
        { label: 'retired Manuell', pattern: /\bManuell\w*\b/i },
        { label: 'retired Soft-Rate-Limit', pattern: /Soft-Rate-Limit/i },
        { label: 'untranslated Auto Full / Auto Fast', pattern: /Auto[\s-](?:Full|Fast)/i },
        { label: 'inconsistent Eine Datei für alle', pattern: /Eine Datei für alle/ },
        { label: 'inconsistent Zeitraum (use Datumsbereich)', pattern: /\bZeitraum\b/ },
      ])
    ).toEqual([]);
    expect(bundles.de.engine_scroll.message).toBe('Scroll');
  });

  it('enforces Spanish Glossary consistency and retired-term purge', () => {
    expect(
      findRuleHits('es', [
        { label: 'retired Historial', pattern: /\bHistorial\b/i },
        { label: 'retired Reciente (as Fetch mode)', pattern: /\bReciente\b/ },
        { label: 'retired Reanudar', pattern: /\bReanudar\b/i, allowKeys: new Set(['batch_resume']) },
        { label: 'retired Súper', pattern: /\bSúper\b/i },
        { label: 'untranslated Auto Full / Auto Fast', pattern: /Auto\s+(?:Full|Fast)/i },
        { label: 'inconsistent Guardados (use Marcadores)', pattern: /\bGuardados\b|pestaña de guardados/ },
        { label: 'inconsistent Uno para todos (use Todo en uno)', pattern: /Uno para todos/i },
        { label: 'inconsistent respaldo/respaldar (use Completar)', pattern: /\brespald(?:o|ar)\b/i },
        { label: 'inconsistent Likes (use Me gusta)', pattern: /\bLikes?\b/ },
      ])
    ).toEqual([]);
  });

  it('enforces French Glossary consistency and retired-term purge', () => {
    expect(
      findRuleHits('fr', [
        { label: 'retired Historique', pattern: /\bHistorique\b/i },
        { label: 'retired Manuel', pattern: /\bManuel\w*\b/i },
        { label: 'retired Standard', pattern: /\bStandard\b/i },
        { label: 'retired Récent', pattern: /\bRécent\b/ },
        { label: 'retired Reprendre', pattern: /\bReprendre\b/i, allowKeys: new Set(['batch_resume']) },
        { label: 'untranslated Auto Full / Auto Fast', pattern: /Auto\s+(?:Full|Fast)/i },
        { label: 'inconsistent Un pour tous (use Tout en un)', pattern: /Un pour tous/i },
        { label: 'inconsistent Registre d’exportation (use Registre d’export)', pattern: /Registre d['’]exportation/i },
        { label: 'inconsistent Likes (use J’aime)', pattern: /\bLikes\b/ },
      ])
    ).toEqual([]);
  });

  it('enforces Japanese Glossary consistency and retired-term purge', () => {
    expect(
      findRuleHits('ja', [
        { label: 'retired 履歴', pattern: /履歴/ },
        { label: 'retired 手動', pattern: /手動/ },
        { label: 'retired 標準', pattern: /標準/ },
        { label: 'retired スーパー', pattern: /スーパー/ },
        { label: 'retired ソフトレート制限', pattern: /ソフトレート制限/ },
        { label: 'untranslated Auto Full / Auto Fast', pattern: /Auto\s+(?:Full|Fast)/i },
        { label: 'inconsistent 1ファイルにまとめる (use まとめて1つ)', pattern: /1ファイルにまとめる/ },
        { label: 'inconsistent 期間指定 (use 日付範囲)', pattern: /期間指定/ },
        { label: 'untranslated Obsidian-friendly', pattern: /Obsidian-friendly/i },
      ])
    ).toEqual([]);
  });

  it('enforces Simplified Chinese Glossary consistency, register (你), and retired-term purge', () => {
    expect(
      findRuleHits('zh_CN', [
        { label: 'retired 历史 / 历史记录', pattern: /历史/ },
        { label: 'retired 手动', pattern: /手动/ },
        { label: 'retired 标准', pattern: /标准/ },
        { label: 'retired 超级', pattern: /超级/ },
        { label: 'retired 软速率限制', pattern: /软速率限制/ },
        { label: 'untranslated Auto Full / Auto Fast', pattern: /Auto\s+(?:Full|Fast)/i },
        { label: 'inconsistent 合并单个文件 (use 合为一个)', pattern: /合并单个文件/ },
        { label: 'inconsistent 账本 (use 导出台账 / 来源台账)', pattern: /账本/ },
        { label: 'formal 您 register clash (use 你)', pattern: /您/ },
        { label: 'inconsistent 喜欢 tab/source name (use 点赞)', pattern: /喜欢/, allowKeys: new Set(['review_text']) },
        { label: 'retired engine-as-mode wording (use 引擎)', pattern: /(?:滚动|自动快速)模式/ },
      ])
    ).toEqual([]);
  });

  it('keeps right-click context menu labels aligned and format acronyms uppercase across all 6 locales', () => {
    const ctxFormatExpectations: Array<[string, string]> = [
      ['ctx_export_pdf', 'PDF'],
      ['ctx_obsidian_tweet', 'Obsidian'],
      ['ctx_copy_tweet', 'Markdown'],
      ['ctx_save_tweet', 'Markdown'],
      ['ctx_copy_txt', 'TXT'],
      ['ctx_download_txt', 'TXT'],
      ['ctx_download_html', 'HTML'],
      ['ctx_download_json', 'JSON'],
      ['ctx_download_csv', 'CSV'],
    ];
    const issues: string[] = [];
    for (const locale of SHIPPED_LOCALES) {
      for (const [key, expectedToken] of ctxFormatExpectations) {
        const msg = bundles[locale][key]?.message ?? '';
        if (!msg.includes(expectedToken)) {
          issues.push(`${locale}:${key} missing "${expectedToken}" → "${msg}"`);
        }
      }
    }
    expect(issues).toEqual([]);

    const bgSource = readFileSync(join(ROOT, 'src', 'background', 'background.ts'), 'utf8');
    expect(bgSource).not.toMatch(/as (?:txt|html|json|csv)'/);
  });
});
