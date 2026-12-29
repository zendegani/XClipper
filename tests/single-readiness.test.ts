// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SingleReadinessInfo } from '../src/types/messages';

const runtime = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome
  .runtime;

type MessageListener = (msg: unknown, sender: unknown, respond: (r: unknown) => void) => boolean;
const messageListeners: MessageListener[] = [];
runtime.onMessage = { addListener: (fn: MessageListener) => messageListeners.push(fn) };

const sendMessage = vi.fn();
runtime.sendMessage = sendMessage;

await import('../src/content/content');

function setLocation(pathname: string): void {
  Object.defineProperty(window, 'location', {
    value: {
      ...window.location,
      pathname,
      search: '',
      hash: '',
      href: `https://x.com${pathname}`,
    },
    writable: true,
    configurable: true,
  });
}

function sendProbe(): SingleReadinessInfo {
  let response: SingleReadinessInfo | undefined;
  const listener = messageListeners[0];
  expect(listener).toBeDefined();
  listener({ action: 'SINGLE_READINESS_PROBE' }, {}, (res) => {
    response = res as SingleReadinessInfo;
  });
  expect(response).toBeDefined();
  return response!;
}

describe('content-script single readiness probe', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    sendMessage.mockClear();
  });

  it('detects a single tweet with handle, opening summary, and media count (excluding avatars, emojis, and quoted media)', () => {
    setLocation('/alice/status/101');
    document.body.innerHTML = `
      <article role="article">
        <div data-testid="User-Name">
          <a href="/alice"><span>Alice</span></a>
          <a href="/alice"><span>@alice</span></a>
        </div>
        <img src="https://pbs.twimg.com/profile_images/1/avatar.jpg" alt="avatar" />
        <a href="/alice/status/101"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
        <div data-testid="tweetText">
          <span>Shipping a fast local clipper</span>
          <img src="https://abs-0.twimg.com/emoji/v2/svg/1f525.svg" alt="🔥" />
        </div>
        <div data-testid="tweetPhoto">
          <img src="https://pbs.twimg.com/media/photo1?format=jpg&name=medium" alt="Chart" />
        </div>
        <video poster="https://pbs.twimg.com/ext_tw_video_thumb/99/pu/img/vid1?format=jpg&name=medium"></video>
        <div role="link">
          <div data-testid="User-Name"><a href="/bob"><span>@bob</span></a></div>
          <div data-testid="tweetText"><span>Quoted post text</span></div>
          <div data-testid="tweetPhoto">
            <img src="https://pbs.twimg.com/media/quoted-photo?format=jpg&name=medium" alt="Quoted" />
          </div>
        </div>
      </article>
    `;

    const info = sendProbe();
    expect(info).toEqual({
      ready: true,
      kind: 'tweet',
      handle: '@alice',
      summary: 'Shipping a fast local clipper 🔥',
      postCount: 1,
      mediaCount: 2,
    });
  });

  it('detects a multi-post thread, stops at reply boundary, skips promoted posts, and sums visible thread media', () => {
    setLocation('/karpathy/status/500');
    document.body.innerHTML = `
      <article role="article">
        <div data-testid="User-Name">
          <a href="/karpathy"><span>Andrej Karpathy</span></a>
          <a href="/karpathy"><span>@karpathy</span></a>
        </div>
        <a href="/karpathy/status/500"><time datetime="2026-05-01T10:00:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>How I organize long-form notes</span></div>
        <div data-testid="tweetPhoto">
          <img src="https://pbs.twimg.com/media/t1?format=jpg&name=large" alt="diagram" />
        </div>
      </article>
      <article role="article">
        <div data-testid="User-Name">
          <a href="/sponsor"><span>Sponsor</span></a>
          <a href="/sponsor"><span>@sponsor</span></a>
          <span>Promoted</span>
        </div>
        <a href="/sponsor/status/999"><time datetime="2026-05-01T10:00:30.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>Buy widgets</span></div>
      </article>
      <article role="article">
        <div data-testid="User-Name">
          <a href="/karpathy"><span>Andrej Karpathy</span></a>
          <a href="/karpathy"><span>@karpathy</span></a>
        </div>
        <a href="/karpathy/status/501"><time datetime="2026-05-01T10:01:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>Second post in the thread</span></div>
        <div data-testid="tweetPhoto">
          <img src="https://pbs.twimg.com/media/t2?format=jpg&name=large" alt="notes" />
        </div>
      </article>
      <article role="article">
        <div data-testid="User-Name">
          <a href="/replyguy"><span>Reply Guy</span></a>
          <a href="/replyguy"><span>@replyguy</span></a>
        </div>
        <a href="/replyguy/status/502"><time datetime="2026-05-01T10:02:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>Great thread!</span></div>
        <div data-testid="tweetPhoto">
          <img src="https://pbs.twimg.com/media/replyimg?format=jpg&name=large" alt="reply" />
        </div>
      </article>
    `;

    const info = sendProbe();
    expect(info).toEqual({
      ready: true,
      kind: 'thread',
      handle: '@karpathy',
      summary: 'How I organize long-form notes',
      postCount: 2,
      mediaCount: 2,
    });
  });

  it('detects a legacy Draft.js article with title, handle, and cover + body media count', () => {
    setLocation('/writer/status/777');
    document.body.innerHTML = `
      <article role="article">
        <div data-testid="User-Name">
          <a href="/writer"><span>Long Writer</span></a>
          <a href="/writer"><span>@writer</span></a>
        </div>
        <div data-testid="tweetPhoto">
          <img src="https://pbs.twimg.com/media/banner?format=jpg&name=large" alt="Cover" />
        </div>
        <div data-testid="twitter-article-title">Designing Calm Archival Tools</div>
        <div data-testid="twitterArticleRichTextView">
          <div data-testid="longformRichTextComponent">
            <div data-contents="true">
              <div data-block="true">Opening paragraph text.</div>
              <img src="https://pbs.twimg.com/media/inline1?format=png&name=large" alt="Figure 1" />
              <img src="https://abs-0.twimg.com/emoji/v2/svg/1f4da.svg" alt="📚" />
            </div>
          </div>
        </div>
      </article>
    `;

    const info = sendProbe();
    expect(info).toEqual({
      ready: true,
      kind: 'article',
      handle: '@writer',
      summary: 'Designing Calm Archival Tools',
      postCount: 1,
      mediaCount: 2,
    });
  });

  it('detects x-web articles and x-web tweets with nested quoted articles', () => {
    setLocation('/xwebdev/status/888');
    document.body.innerHTML = `
      <div role="article" data-href="/xwebdev/status/888">
        <article>
          <div data-anchor-to-hovered-child="true">
            <a href="/xwebdev"><span>XWeb Dev</span></a>
            <a href="/xwebdev"><span>@xwebdev</span></a>
          </div>
          <a href="/xwebdev/status/888" id="888-time">1h</a>
          <div dir="auto" lang="en">Rebuilt x-web status post</div>
          <img src="https://pbs.twimg.com/media/xweb1?format=jpg&name=large" alt="Screenshot" />
          <div role="link" data-href="/other/status/889">
            <article>
              <div data-anchor-to-hovered-child="true"><a href="/other"><span>@other</span></a></div>
              <div dir="auto" lang="en">Quoted x-web tweet</div>
              <img src="https://pbs.twimg.com/media/quoted-xweb?format=jpg&name=large" alt="Quoted" />
            </article>
          </div>
        </article>
      </div>
    `;

    expect(sendProbe()).toEqual({
      ready: true,
      kind: 'tweet',
      handle: '@xwebdev',
      summary: 'Rebuilt x-web status post',
      postCount: 1,
      mediaCount: 1,
    });

    // Now test x-web article markup
    setLocation('/xwebauthor/status/890');
    document.body.innerHTML = `
      <article>
        <div data-anchor-to-hovered-child="true">
          <a href="/xwebauthor"><span>XWeb Author</span></a>
          <a href="/xwebauthor"><span>@xwebauthor</span></a>
        </div>
        <div data-article-part="cover">
          <img src="https://pbs.twimg.com/media/xweb-cover?format=jpg&name=large" alt="Article cover image" />
        </div>
        <div data-article-part="title">X-Web Longform Note</div>
        <div data-article-part="body">
          <div class="x-article-body">
            <p>Body text</p>
            <img src="https://pbs.twimg.com/media/xweb-fig1?format=jpg&name=large" alt="Fig 1" />
          </div>
        </div>
      </article>
    `;

    expect(sendProbe()).toEqual({
      ready: true,
      kind: 'article',
      handle: '@xwebauthor',
      summary: 'X-Web Longform Note',
      postCount: 1,
      mediaCount: 2,
    });
  });

  it('truncates long summaries cleanly and normalizes whitespace', () => {
    setLocation('/long/status/303');
    const longText = `First line\n\n   ${'word '.repeat(40)}tail`;
    document.body.innerHTML = `
      <article role="article">
        <div data-testid="User-Name"><a href="/long"><span>@long</span></a></div>
        <a href="/long/status/303"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>${longText}</span></div>
      </article>
    `;

    const info = sendProbe();
    expect(info.ready).toBe(true);
    expect(info.summary).toBeDefined();
    expect(info.summary!.length).toBeLessThanOrEqual(120);
    expect(info.summary!.endsWith('…')).toBe(true);
    expect(info.summary).not.toMatch(/\n|\s{2,}/);
  });

  it('returns idle ready:false on non-status pages and needsReload:true when a status page has no focal post', () => {
    setLocation('/home');
    expect(sendProbe()).toEqual({ ready: false });

    setLocation('/alice/status/404');
    document.body.innerHTML = `<main><div>Loading…</div></main>`;
    expect(sendProbe()).toEqual({ ready: false, needsReload: true });
  });

  it('stays ready on a scrolled long thread when the focal root tweet has been virtualized out of DOM', () => {
    setLocation('/karpathy/status/500');
    document.body.innerHTML = `
      <article role="article">
        <div data-testid="User-Name"><a href="/karpathy"><span>@karpathy</span></a></div>
        <a href="/karpathy/status/504"><time datetime="2026-05-01T10:04:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>Post 5 further down the scrolled thread</span></div>
      </article>
      <article role="article">
        <div data-testid="User-Name"><a href="/karpathy"><span>@karpathy</span></a></div>
        <a href="/karpathy/status/505"><time datetime="2026-05-01T10:05:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>Post 6 in the thread</span></div>
      </article>
    `;

    expect(sendProbe()).toEqual({
      ready: true,
      kind: 'thread',
      handle: '@karpathy',
      summary: 'Post 5 further down the scrolled thread',
      postCount: 2,
      mediaCount: 0,
    });
  });

  it('skips videos and images inside embedded tweets when counting article media', () => {
    setLocation('/xwebauthor/status/891');
    document.body.innerHTML = `
      <article>
        <div data-anchor-to-hovered-child="true"><a href="/xwebauthor"><span>@xwebauthor</span></a></div>
        <div data-article-part="title">Embedded Video Article</div>
        <div data-article-part="body">
          <div class="x-article-body">
            <img src="https://pbs.twimg.com/media/own-fig?format=jpg&name=large" alt="Own figure" />
            <article>
              <video poster="https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/embed?format=jpg&name=medium"></video>
              <img src="https://pbs.twimg.com/media/embed-img?format=jpg&name=large" alt="Embedded" />
            </article>
          </div>
        </div>
      </article>
    `;

    expect(sendProbe()).toEqual({
      ready: true,
      kind: 'article',
      handle: '@xwebauthor',
      summary: 'Embedded Video Article',
      postCount: 1,
      mediaCount: 1,
    });
  });

  it('is strictly read-only: never scrolls, mutates the DOM, or sends background messages', () => {
    setLocation('/alice/status/101');
    document.body.innerHTML = `
      <article role="article">
        <div data-testid="User-Name"><a href="/alice"><span>@alice</span></a></div>
        <a href="/alice/status/101"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>Read-only check</span></div>
      </article>
    `;
    const beforeHtml = document.body.innerHTML;
    const scrollTo = vi.fn();
    const scrollBy = vi.fn();
    window.scrollTo = scrollTo;
    window.scrollBy = scrollBy;

    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });

    const info = sendProbe();
    observer.disconnect();

    expect(info.ready).toBe(true);
    expect(document.body.innerHTML).toBe(beforeHtml);
    expect(mutations).toHaveLength(0);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scrollBy).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
