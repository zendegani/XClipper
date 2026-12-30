// Fill in the MP4 URLs the DOM never exposes.
//
// X plays video through MSE, so a DOM-extracted video node carries only its
// poster: `url === posterUrl`, which is exactly what isDownloadableVideo and
// renderMediaItem test for before treating a node as a real video. The variant
// list lives only in X's GraphQL payload, so the single-export path resolves it
// separately and applies it here, keyed by poster.
//
// Matching is on the poster's extensionless path rather than its full URL: the
// DOM and the GraphQL payload agree on the media key in the path, but not
// always on the query string (`?format=webp&name=medium`) or image format
// extension (`.jpg` vs `.webp` / `.png`). A node whose poster isn't in the map
// is left exactly as it was, so an unresolved video degrades to the thumbnail
// it renders today rather than breaking the export.

import type { Document, MediaItem } from './types';
import { walkDocument } from './walk';

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp)$/i;

function normalizePosterKey(key: string): string {
  return key.toLowerCase().replace(IMAGE_EXT_RE, '');
}

export function posterKey(url: string): string | null {
  try {
    return normalizePosterKey(new URL(url).pathname);
  } catch {
    return null;
  }
}

// Mutates `doc` in place — it is a fresh structure deserialized off the message
// boundary, never shared state. Returns how many nodes were filled in.
export function applyVideoUrls(doc: Document, mp4ByPoster: Map<string, string>): number {
  if (mp4ByPoster.size === 0) return 0;
  const normalized = new Map<string, string>();
  for (const [key, url] of mp4ByPoster) {
    normalized.set(normalizePosterKey(key), url);
  }
  let applied = 0;

  walkDocument(doc, {
    tweet(tweet) {
      for (const media of tweet.media) {
        if (applyToMedia(media, normalized)) applied++;
      }
    },
    video(block) {
      if (block.sourceUrl !== block.posterUrl) return;
      const mp4 = lookup(block.posterUrl, normalized);
      if (!mp4) return;
      block.sourceUrl = mp4;
      applied++;
    },
  });

  return applied;
}

function lookup(poster: string | undefined, map: Map<string, string>): string | undefined {
  if (!poster) return undefined;
  const key = posterKey(poster);
  return key ? map.get(key) : undefined;
}

function applyToMedia(media: MediaItem, map: Map<string, string>): boolean {
  if (media.kind !== 'video' && media.kind !== 'gif') return false;
  // Already carries a real source (Auto Full/Auto Fast built this node) — leave it.
  if (media.url !== media.posterUrl) return false;
  const mp4 = lookup(media.posterUrl, map);
  if (!mp4) return false;
  media.url = mp4;
  return true;
}
