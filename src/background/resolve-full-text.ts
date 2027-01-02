// Fill in the full text of the posts X showed only as a preview (issue #184).
//
// On a permalink X shows the requested post in full and cuts every other post
// at about 280 characters, so single export asks here for the rest. Two ways,
// tried in order:
//
//   1. When Media or Auto Full/Auto Fast already granted webRequest, TweetDetail carries the
//      full text (`note_tweet`) of the whole conversation — one call for the
//      requested post, plus one per post it didn't carry (an article's embeds).
//   2. Otherwise, or for whatever that left, open each post's own page in an
//      unfocused window, where X shows it in full, and read it with the DOM
//      extractor (full-text.ts, `#xclipper=fulltext`).
//
// Best-effort, like resolve-video.ts: a post neither way fills stays cut off,
// and the renderers end it with a link to the post.

import type { InlineNode } from '../ast/types';
import {
  FULL_TEXT_BG_TIMEOUT_MS,
  filterValidFullTextPosts,
  resolveFullTextPayloads,
  type FullTextPost,
} from '../shared/full-text-resolver';
import { fullTextMarkerHash } from '../shared/x-routes';
import type {
  FullTextResultMessage,
  ResolveFullTextRequest,
  ResolveFullTextResponse,
} from '../types/messages';
import { xGraphqlClient, type XGraphqlClient } from './x-graphql-client';

const log = (...args: unknown[]): void => console.log('[xclipper full-text]', ...args);

export async function resolveFullText(
  msg: ResolveFullTextRequest,
  client: Pick<XGraphqlClient, 'fetchTweetDetail'> = xGraphqlClient
): Promise<ResolveFullTextResponse> {
  const posts = filterValidFullTextPosts(msg.posts);
  if (posts.length === 0) return { texts: [] };

  const texts = await resolveFullTextPayloads({
    focalTweetId: msg.tweetId,
    posts,
    fetchPayload: (id) => client.fetchTweetDetail(id),
    onError: (err) => log('TweetDetail failed, reading the posts from their pages:', err),
  });
  await fromPostPages(posts.filter((p) => !texts.has(p.tweetId)), texts);
  return { texts: [...texts] };
}

// Post id → the waiting fromPostPages step, settled by FULL_TEXT_RESULT.
const waiting = new Map<string, (text: InlineNode[] | undefined) => void>();

// One window for every post, like the Scroll batch worker: unfocused, so the
// popup stays open, and wide enough for X's full layout. Stops at the first
// page that gives no text: a sign-in or rate-limit page would block every
// post after it too. Only posts X just showed on the user's page get here, so
// none is a deleted one. Closing the window ends it at once.
async function fromPostPages(posts: FullTextPost[], texts: Map<string, InlineNode[]>): Promise<void> {
  let windowId: number | undefined;
  let tabId: number | undefined;
  let current: string | undefined;
  const onRemoved = (id: number): void => {
    if (id !== windowId) return;
    windowId = undefined;
    if (current) waiting.get(current)?.(undefined);
  };
  chrome.windows.onRemoved.addListener(onRemoved);
  try {
    for (const post of posts) {
      current = post.tweetId;
      const text = new Promise<InlineNode[] | undefined>((resolve) => {
        const settle = (value: InlineNode[] | undefined): void => {
          clearTimeout(timer);
          waiting.delete(post.tweetId);
          resolve(value);
        };
        const timer = setTimeout(() => settle(undefined), FULL_TEXT_BG_TIMEOUT_MS);
        waiting.set(post.tweetId, settle);
      });
      // Pass &original=1 when the user was viewing the post untranslated (e.g.
      // clicked "Show original") so the background tab flips X's auto-translate
      // back to original before reading it (#206).
      const hash = fullTextMarkerHash(!post.translated);
      const url = `https://x.com/${post.handle}/status/${post.tweetId}${hash}`;
      if (tabId === undefined) {
        const win = await chrome.windows.create({ url, focused: false, type: 'popup', width: 1100, height: 900 });
        windowId = win?.id;
        tabId = win?.tabs?.[0]?.id;
        // Without the tab, the next post would open a second window.
        if (tabId === undefined) throw new Error('the window opened without a tab');
      } else {
        await chrome.tabs.update(tabId, { url });
      }
      const full = await text;
      if (!full?.length) {
        log('no full text from the page of', post.tweetId, '— leaving the rest cut off');
        return;
      }
      texts.set(post.tweetId, full);
    }
  } catch (err) {
    log('reading posts from their pages stopped:', err);
  } finally {
    chrome.windows.onRemoved.removeListener(onRemoved);
    if (windowId !== undefined) await chrome.windows.remove(windowId).catch(() => {});
  }
}

export function receiveFullText(msg: FullTextResultMessage): void {
  waiting.get(msg.tweetId)?.(msg.text);
}
