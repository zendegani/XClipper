// The store review banner. Shown inside the popup body once the user has
// produced enough exports (see shared/review-prompt for the counter and
// cadence). The three outcomes map to: Rate (open store + close forever),
// Maybe later (snooze once), and the × close (treated as "No thanks" — close).

import {
  loadReviewState,
  saveReviewState,
  shouldShowReview,
  snoozeReview,
  closeReview,
  getStoreReviewUrl,
  isFirefoxRuntime,
} from '../shared/review-prompt';
import type { PopupDom } from './dom';
import { t } from './i18n';

export async function initReviewBanner(dom: PopupDom, signal: AbortSignal): Promise<void> {
  const { reviewBanner, reviewClose, reviewLater, reviewRate } = dom;
  if (!reviewBanner || signal.aborted) return;

  const state = await loadReviewState();
  if (signal.aborted || !shouldShowReview(state)) return;

  if (reviewRate && isFirefoxRuntime()) {
    reviewRate.textContent = t('review_rate_firefox', 'Rate on Firefox Add-ons');
  }

  reviewBanner.classList.remove('hidden');

  const dismiss = () => reviewBanner.classList.add('hidden');

  reviewRate?.addEventListener(
    'click',
    () => {
      saveReviewState(closeReview(state));
      chrome.tabs.create({ url: getStoreReviewUrl() });
      dismiss();
    },
    { signal }
  );

  reviewLater?.addEventListener(
    'click',
    () => {
      saveReviewState(snoozeReview(state));
      dismiss();
    },
    { signal }
  );

  reviewClose?.addEventListener(
    'click',
    () => {
      saveReviewState(closeReview(state));
      dismiss();
    },
    { signal }
  );
}
