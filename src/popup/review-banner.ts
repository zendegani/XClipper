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
import { reviewBanner, reviewClose, reviewLater, reviewRate } from './dom';

export async function initReviewBanner(): Promise<void> {
  if (!reviewBanner) return;

  const state = await loadReviewState();
  if (!shouldShowReview(state)) return;

  if (reviewRate && isFirefoxRuntime()) {
    reviewRate.textContent = chrome.i18n.getMessage('review_rate_firefox') || 'Rate on Firefox Add-ons';
  }

  reviewBanner.classList.remove('hidden');

  const dismiss = () => reviewBanner?.classList.add('hidden');

  reviewRate?.addEventListener('click', () => {
    saveReviewState(closeReview(state));
    chrome.tabs.create({ url: getStoreReviewUrl() });
    dismiss();
  });

  reviewLater?.addEventListener('click', () => {
    saveReviewState(snoozeReview(state));
    dismiss();
  });

  reviewClose?.addEventListener('click', () => {
    saveReviewState(closeReview(state));
    dismiss();
  });
}
