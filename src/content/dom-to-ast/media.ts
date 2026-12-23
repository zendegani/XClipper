import type { MediaItem } from '../../ast/types';
import { SELECTORS, isOwnDescendant } from '../dom';
import { hostMatches } from '../../shared/media';

// Video thumbnail hosts on pbs.twimg.com. A thumb img with one of these path
// segments is a video (or GIF) whose <video> player hasn't mounted yet —
// without this check, an un-hydrated video is misclassified as an image.
export const VIDEO_THUMB_RE = /\/(amplify_video_thumb|tweet_video_thumb|ext_tw_video_thumb)\//;

// Rewrite a thumb img/poster URL (…/HE6Z?format=webp&name=medium) into the
// canonical path form GraphQL media_url_https carries (…/HE6Z.jpg), so
// hydrated, un-hydrated, and GraphQL extractions produce identical URLs.
// pbs.twimg.com only serves .jpg and .png as path extensions (.webp and .jpeg
// return 404), so any other format maps to .jpg.
export function canonicalVideoThumbUrl(src: string): string {
  try {
    const u = new URL(src);
    const format = u.searchParams.get('format')?.toLowerCase();
    if (format && !/\.[a-z0-9]+$/i.test(u.pathname)) {
      const ext = format === 'png' ? 'png' : 'jpg';
      return `${u.origin}${u.pathname}.${ext}`;
    }
    return src;
  } catch {
    return src;
  }
}

function isXwebNonPhotoImg(img: Element): boolean {
  const alt = (img.getAttribute('alt') || '').trim();
  if (alt === 'Video thumbnail' || alt === 'Card image' || alt === 'Article cover image') {
    return true;
  }
  if (img.closest('[role="group"][aria-label="Video"]')) return true;
  return false;
}

export function extractMedia(scope: Element, excludeContainers: Element[]): MediaItem[] {
  const inExcluded = (el: Element) =>
    !isOwnDescendant(scope, el) || excludeContainers.some((c) => c.contains(el));

  const out: MediaItem[] = [];

  const videos = Array.from(scope.querySelectorAll('video')).filter(
    (v) => !inExcluded(v)
  );
  const videoPosters = new Set<string>();
  for (const video of videos) {
    const rawPoster = video.getAttribute('poster');
    if (!rawPoster) continue;
    const poster = canonicalVideoThumbUrl(rawPoster);
    videoPosters.add(rawPoster);
    videoPosters.add(poster);
    out.push({ kind: 'video', url: poster, posterUrl: poster });
  }

  const legacyPhotos = Array.from(scope.querySelectorAll(`${SELECTORS.tweetPhoto} img`))
    .filter((img) => !inExcluded(img));
  const photoImgs = legacyPhotos.length > 0
    ? legacyPhotos
    : Array.from(scope.querySelectorAll('img[src*="pbs.twimg.com/"]'))
        .filter((img) => !inExcluded(img) && !isXwebNonPhotoImg(img));

  for (const img of photoImgs) {
    let src = (img as HTMLImageElement).src;
    if (!src) continue;
    if (src.includes('emoji') || src.includes('profile_images') || src.includes('hashflags')) continue;
    if (videoPosters.has(src) || videoPosters.has(canonicalVideoThumbUrl(src))) continue;
    if (VIDEO_THUMB_RE.test(src)) {
      const url = canonicalVideoThumbUrl(src);
      // The canonical form may match a poster we already emitted above.
      if (!videoPosters.has(url)) {
        videoPosters.add(url);
        out.push({ kind: 'video', url, posterUrl: url });
      }
      continue;
    }
    if (hostMatches(src, 'pbs.twimg.com')) {
      src = src.replace(/&name=\w+/, '&name=large');
    }
    const alt = img.getAttribute('alt') || undefined;
    out.push({ kind: 'image', url: src, ...(alt ? { alt } : {}) });
  }

  return out;
}
