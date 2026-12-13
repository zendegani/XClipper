import type { PollNode, PollChoice } from '../../ast/types';
import { isOwnDescendant } from '../dom';

export function extractPoll(article: Element): PollNode | undefined {
  const legacyPoll = article.querySelector('[data-testid="cardPoll"]');
  if (legacyPoll) {
    return extractLegacyPoll(legacyPoll);
  }
  return extractXwebPoll(article);
}

function extractLegacyPoll(pollEl: Element): PollNode | undefined {
  const choices: PollChoice[] = [];
  for (const choice of pollEl.querySelectorAll('li[role="listitem"], [role="radio"]')) {
    let percent: number | undefined;
    for (const el of choice.querySelectorAll('span, div')) {
      const t = (el.textContent || '').trim();
      const m = t.match(/^(\d+(?:\.\d+)?)%$/);
      if (m) {
        percent = Number(m[1]);
        break;
      }
    }
    let label = (choice.textContent || '').replace(/\s+/g, ' ').trim();
    if (percent !== undefined && label.endsWith(`${percent}%`)) {
      label = label.slice(0, label.length - `${percent}%`.length).trim();
    }
    if (!label) continue;
    choices.push(percent === undefined ? { label } : { label, percent });
  }
  if (choices.length === 0) return undefined;

  // Footer: drop the choices and the radiogroup's notice, then read remaining
  // text — typically "N votes · <status>".
  const clone = pollEl.cloneNode(true) as Element;
  clone.querySelectorAll('ul, [role="radiogroup"]').forEach((el) => el.remove());
  const noticeId = pollEl.querySelector('[role="radiogroup"]')?.getAttribute('aria-describedby');
  if (noticeId) clone.querySelector(`[id="${noticeId}"]`)?.remove();
  const footer = (clone.textContent || '')
    .replace(/\s+/g, ' ')
    .replace(/\s*·\s*/g, ' · ')
    .trim();

  return footer ? { type: 'poll', choices, footer } : { type: 'poll', choices };
}

// x-web renders closed polls as `[role="list"]` with `[role="listitem"]` bars
// carrying `--poll-choice-share` and `.sr-only` percentages, and open polls as
// `[role="radiogroup"]` with `[role="radio"]` choices.
function extractXwebPoll(article: Element): PollNode | undefined {
  const listEl =
    Array.from(article.querySelectorAll('[role="list"]')).find(
      (el) =>
        isOwnDescendant(article, el) &&
        !!el.querySelector('[role="listitem"] [style*="--poll-choice-share"]')
    ) ||
    Array.from(article.querySelectorAll('[role="radiogroup"]')).find(
      (el) => isOwnDescendant(article, el) && !!el.querySelector('[role="radio"]')
    );
  if (!listEl) return undefined;

  const choices: PollChoice[] = [];
  for (const choice of listEl.querySelectorAll('[role="listitem"], [role="radio"]')) {
    let percent: number | undefined;
    const srPercent = choice.querySelector('.sr-only')?.textContent?.trim() || '';
    const srMatch = srPercent.match(/^(\d+(?:\.\d+)?)%$/);
    if (srMatch) {
      percent = Number(srMatch[1]);
    }

    // Strip aria-hidden animated digits / ghost data-label spans and sr-only
    // percentage before reading the choice text.
    const clone = choice.cloneNode(true) as Element;
    clone.querySelectorAll('[aria-hidden="true"], .sr-only').forEach((el) => el.remove());
    let label = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    if (percent !== undefined && label.endsWith(`${percent}%`)) {
      label = label.slice(0, label.length - `${percent}%`.length).trim();
    }
    if (!label) continue;
    choices.push(percent === undefined ? { label } : { label, percent });
  }
  if (choices.length === 0) return undefined;

  // Footer sits right after the list in an `.x-middot-group` whose CSS adds
  // middots between child spans, so join non-empty child texts with " · ".
  let footer = '';
  const footerContainer = listEl.nextElementSibling;
  if (footerContainer) {
    const middotGroup = footerContainer.querySelector('.x-middot-group') || footerContainer;
    const parts = Array.from(middotGroup.children)
      .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    footer = parts.length > 0
      ? parts.join(' · ')
      : (footerContainer.textContent || '').replace(/\s+/g, ' ').replace(/\s*·\s*/g, ' · ').trim();
  }

  return footer ? { type: 'poll', choices, footer } : { type: 'poll', choices };
}
