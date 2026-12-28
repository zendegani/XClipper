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

export async function initReviewBanner(): Promise<void> {
  const banner = document.getElementById('review-banner');
  if (!banner) return;

  const state = await loadReviewState();
  if (!shouldShowReview(state)) return;

  const rateBtn = document.getElementById('review-rate');
  if (rateBtn && isFirefoxRuntime()) {
    rateBtn.textContent = chrome.i18n.getMessage('review_rate_firefox') || 'Rate on Firefox Add-ons';
  }

  banner.classList.remove('hidden');

  const dismiss = () => banner.classList.add('hidden');

  rateBtn?.addEventListener('click', () => {
    saveReviewState(closeReview(state));
    chrome.tabs.create({ url: getStoreReviewUrl() });
    dismiss();
  });

  document.getElementById('review-later')?.addEventListener('click', () => {
    saveReviewState(snoozeReview(state));
    dismiss();
  });

  document.getElementById('review-close')?.addEventListener('click', () => {
    saveReviewState(closeReview(state));
    dismiss();
  });
}
