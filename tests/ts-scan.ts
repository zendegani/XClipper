import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const POPUP_DIR = resolve(__dirname, '../src/popup');

// Strips // and /* */ comments while preserving string and template literals
// verbatim (so URLs like 'https://x.com/...' are never truncated).
export function stripCommentsPreservingStrings(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += source[i];
          i++;
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }

    if (ch === '`') {
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += source[i];
          i++;
        } else if (c === '`') {
          break;
        }
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

// Extracts the substring inside a balanced delimiter pair (e.g. '{' / '}' or '(' / ')')
// starting at `openIndex` in comment-stripped code, ignoring delimiters inside string literals.
export function extractBalanced(
  code: string,
  openIndex: number,
  openChar: '{' | '(',
  closeChar: '}' | ')'
): string | null {
  if (code[openIndex] !== openChar) return null;
  let depth = 0;
  let i = openIndex;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return code.slice(openIndex + 1, i);
    }
    i++;
  }
  return null;
}

export function readPopupTsFiles(): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of readdirSync(POPUP_DIR).filter((f) => f.endsWith('.ts')).sort()) {
    const raw = readFileSync(join(POPUP_DIR, file), 'utf8');
    out.set(file, stripCommentsPreservingStrings(raw));
  }
  return out;
}
