import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { extract } from '../src/content/content';
import { domToAst, domToAstWithHints } from '../src/content/dom-to-ast';
import { extractSsrGraphqlPayloads, resolveFullTextFromSsr } from '../src/content/ssr-full-text';
import { truncatedTweets } from '../src/ast/full-text';
import { renderPdfHtml } from '../src/ast/render-pdf-html';
import type { Document, TweetNode } from '../src/ast/types';

// Issue #184: on a permalink X previews every post but the requested one and
// puts a "Show more" button right after its text, as captured from a live
// thread. Here @bob's long post is the one @alice's requested reply answers.
function buildReply(): void {
  document.body.innerHTML = `
    <article role="article">
      <div data-testid="User-Name">
        <a href="/bob"><span>Bob</span></a>
        <a href="/bob"><span>@bob</span></a>
      </div>
      <a href="/bob/status/111"><time datetime="2026-05-01T00:00:00.000Z">May 1</time></a>
      <div>
        <div data-testid="tweetText"><span>A long post that X cuts off right in the</span></div>
        <button role="button" data-testid="tweet-text-show-more-link" type="button"><span>Show more</span></button>
      </div>
    </article>
    <article role="article">
      <div data-testid="User-Name">
        <a href="/alice"><span>Alice</span></a>
        <a href="/alice"><span>@alice</span></a>
      </div>
      <a href="/alice/status/222"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
      <div><div data-testid="tweetText"><span>Agreed</span></div></div>
    </article>
  `;
  const url = 'https://x.com/alice/status/222';
  Object.defineProperty(window, 'location', {
    value: { ...window.location, pathname: '/alice/status/222', href: url, hash: '' },
    writable: true,
    configurable: true,
  });
}

const runtime = (globalThis as unknown as { chrome: { runtime: { sendMessage: unknown } } }).chrome.runtime;
const originalSendMessage = runtime.sendMessage;

function answerFullText(texts: [string, TweetNode['text']][]): ReturnType<typeof vi.fn> {
  const send = vi.fn((_msg: unknown, cb: (r: unknown) => void) => cb({ texts }));
  runtime.sendMessage = send;
  return send;
}

describe('posts X cut off at "Show more"', () => {
  beforeEach(buildReply);
  afterEach(() => {
    runtime.sendMessage = originalSendMessage;
  });

  it('marks the cut-off post and ends its text with a link to it', async () => {
    const res = await extract({ singleTweet: true, fullText: false });
    const doc = res.data!.body!;
    expect(doc.context?.[0].truncated).toBe(true);
    expect((doc.body as TweetNode).truncated).toBeUndefined();
    expect(res.data!.markdown).toContain(
      'cuts off right in the… [Show more](https://x.com/bob/status/111)'
    );
  });

  it('fills in the full text the background found and drops the link', async () => {
    const send = answerFullText([['111', [{ type: 'text', value: 'A long post that X cuts off right in the middle.' }]]]);
    const res = await extract({ singleTweet: true });
    expect(send.mock.calls[0][0]).toEqual({
      action: 'RESOLVE_FULL_TEXT',
      tweetId: '222',
      posts: [{ tweetId: '111', handle: 'bob' }],
    });
    expect(res.data!.body!.context?.[0].truncated).toBeUndefined();
    expect(res.data!.markdown).toContain('cuts off right in the middle.');
    expect(res.data!.markdown).not.toContain('Show more');
  });

  it('keeps the link when the background found nothing', async () => {
    answerFullText([]);
    const res = await extract({ singleTweet: true });
    expect(res.data!.markdown).toContain('[Show more](https://x.com/bob/status/111)');
  });

  it('keeps the preview when the background found an empty text', async () => {
    answerFullText([['111', []]]);
    const res = await extract({ singleTweet: true });
    expect(res.data!.markdown).toContain('cuts off right in the… [Show more](https://x.com/bob/status/111)');
  });

  it("doesn't take a quote's cut-off for the post's own", async () => {
    // @bob's post has no text of its own, so the quote card's text comes first.
    document.querySelector('article')!.outerHTML = `
      <article role="article">
        <div data-testid="User-Name">
          <a href="/bob"><span>Bob</span></a>
          <a href="/bob"><span>@bob</span></a>
        </div>
        <a href="/bob/status/111"><time datetime="2026-05-01T00:00:00.000Z">May 1</time></a>
        <div role="link">
          <div>
            <div data-testid="tweetText"><span>A long quoted post that X cuts off</span></div>
            <button role="button" data-testid="tweet-text-show-more-link" type="button"><span>Show more</span></button>
          </div>
        </div>
      </article>`;
    const res = await extract({ singleTweet: true, fullText: false });
    expect(res.data!.body!.context?.[0].truncated).toBeUndefined();
  });

  it('marks truncated auto-translated x-web posts with translated: true on RESOLVE_FULL_TEXT (#206)', async () => {
    document.body.innerHTML = `
      <main>
        <div role="article" data-href="/bob/status/111">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/bob"><div dir="auto">Bob</div></a>
              <a href="/bob"><span dir="ltr">@bob</span></a>
            </div>
            <div class="whitespace-pre-wrap letterforms-chirp" dir="auto">
              <span>Translated preview cut off</span> <button type="button">Show more</button>
            </div>
            <a id="_r_1_-time" href="/bob/status/111">Dec 23</a>
          </article>
        </div>
        <div role="article" data-href="/carol/status/112">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/carol"><div dir="auto">Carol</div></a>
              <a href="/carol"><span dir="ltr">@carol</span></a>
            </div>
            <div class="whitespace-pre-wrap letterforms-chirp" dir="auto" lang="en">
              <span>Untranslated preview cut off</span> <button type="button">Show more</button>
            </div>
            <a id="_r_2_-time" href="/carol/status/112">Dec 23</a>
          </article>
        </div>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div dir="auto" lang="en"><span>Agreed</span></div>
          <a href="/alice/status/222">Dec 23</a>
        </article>
      </main>`;
    const send = answerFullText([
      ['111', [{ type: 'text', value: 'Translated full text.' }]],
      ['112', [{ type: 'text', value: 'Untranslated full text.' }]],
    ]);
    const res = await extract({ singleTweet: true });
    expect(send.mock.calls[0][0]).toEqual({
      action: 'RESOLVE_FULL_TEXT',
      tweetId: '222',
      posts: [
        { tweetId: '111', handle: 'bob', translated: true },
        { tweetId: '112', handle: 'carol' },
      ],
    });
    expect(res.data!.markdown).toContain('Translated full text.');
    expect(res.data!.markdown).toContain('Untranslated full text.');
  });
});

describe('the post\'s own page (#xclipper=fulltext)', () => {
  afterEach(() => {
    runtime.sendMessage = originalSendMessage;
  });

  it('waits out an error in the sidebar while the post loads', async () => {
    // The 1100 px window shows the Trending sidebar, which can say this on a
    // normal page (as in the Huawei capture) before the post has loaded.
    document.body.innerHTML = `
      <div id="react-root">
        <div data-testid="primaryColumn"></div>
        <div data-testid="sidebarColumn"><span>Something went wrong. Try reloading.</span></div>
      </div>`;
    Object.defineProperty(window, 'location', {
      value: {
        ...window.location,
        pathname: '/bob/status/111',
        href: 'https://x.com/bob/status/111#xclipper=fulltext',
        hash: '#xclipper=fulltext',
      },
      writable: true,
      configurable: true,
    });
    const result = new Promise<unknown>((resolve) => {
      runtime.sendMessage = vi.fn((msg: { action: string }) => {
        if (msg.action === 'FULL_TEXT_RESULT') resolve(msg);
      });
    });
    vi.resetModules();
    await import('../src/content/content');
    await new Promise((r) => setTimeout(r, 400));
    document.querySelector('[data-testid="primaryColumn"]')!.innerHTML = `
      <article role="article">
        <div data-testid="User-Name">
          <a href="/bob"><span>Bob</span></a>
          <a href="/bob"><span>@bob</span></a>
        </div>
        <a href="/bob/status/111"><time datetime="2026-05-01T00:00:00.000Z">May 1</time></a>
        <div data-testid="tweetText"><span>A long post, in full.</span></div>
      </article>`;
    expect(await result).toEqual({
      action: 'FULL_TEXT_RESULT',
      tweetId: '111',
      text: [{ type: 'text', value: 'A long post, in full.' }],
    });
  });

  it('clicks Show original when #xclipper=fulltext&original=1 opens auto-translated (#206)', async () => {
    document.body.innerHTML = `
      <main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/bob"><div dir="auto">Bob</div></a>
            <a href="/bob"><span dir="ltr">@bob</span></a>
          </div>
          <div class="flex items-center">
            <div class="flex items-center gap-1">
              <span><svg data-icon="icon-logo-grok"></svg></span>
              <span>Translated from Persian</span>
              <button type="button" id="toggle-original"><span>Show original</span></button>
            </div>
            <button data-slot="xds-button" aria-haspopup="dialog" aria-label="About automatic translation" id="about-btn" type="button"></button>
          </div>
          <div class="whitespace-pre-wrap letterforms-chirp" dir="auto"><span>Auto-translated English text</span></div>
          <a href="/bob/status/111">Aug 25</a>
        </article>
      </main>`;
    const aboutClicked = vi.fn();
    document.getElementById('about-btn')!.addEventListener('click', aboutClicked);
    document.getElementById('toggle-original')!.addEventListener('click', () => {
      const textEl = document.querySelector('div[dir="auto"].letterforms-chirp')!;
      textEl.setAttribute('lang', 'fa');
      textEl.innerHTML = '<span>متن کامل اصلی فارسی</span>';
    });
    Object.defineProperty(window, 'location', {
      value: {
        ...window.location,
        pathname: '/bob/status/111',
        href: 'https://x.com/bob/status/111#xclipper=fulltext&original=1',
        hash: '#xclipper=fulltext&original=1',
      },
      writable: true,
      configurable: true,
    });
    const result = new Promise<unknown>((resolve) => {
      runtime.sendMessage = vi.fn((msg: { action: string }) => {
        if (msg.action === 'FULL_TEXT_RESULT') resolve(msg);
      });
    });
    vi.resetModules();
    await import('../src/content/content');
    expect(await result).toEqual({
      action: 'FULL_TEXT_RESULT',
      tweetId: '111',
      text: [{ type: 'text', value: 'متن کامل اصلی فارسی' }],
    });
    expect(aboutClicked).not.toHaveBeenCalled();
  });

  it('retries clicking Show original when SSR button hydrates asynchronously (#206)', async () => {
    document.body.innerHTML = `
      <main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/bob"><div dir="auto">Bob</div></a>
            <a href="/bob"><span dir="ltr">@bob</span></a>
          </div>
          <div class="flex items-center">
            <div class="flex items-center gap-1">
              <span><svg data-icon="icon-logo-grok"></svg></span>
              <span>Translated from Persian</span>
              <button type="button" id="toggle-original"><span>Show original</span></button>
            </div>
            <button data-slot="xds-button" aria-haspopup="dialog" aria-label="About automatic translation" id="about-btn" type="button"></button>
          </div>
          <div class="whitespace-pre-wrap letterforms-chirp" dir="auto"><span>Auto-translated English text</span></div>
          <a href="/bob/status/111">Aug 25</a>
        </article>
      </main>`;
    // Simulate SSR: button is already in the DOM at document_idle, but React
    // does not attach its click handler until hydration completes (~200 ms later),
    // and TanStack Router clears the hash during hydration.
    setTimeout(() => {
      Object.defineProperty(window, 'location', {
        value: {
          ...window.location,
          pathname: '/bob/status/111',
          href: 'https://x.com/bob/status/111',
          hash: '',
        },
        writable: true,
        configurable: true,
      });
      document.getElementById('toggle-original')!.addEventListener('click', () => {
        const textEl = document.querySelector('div[dir="auto"].letterforms-chirp')!;
        textEl.setAttribute('lang', 'fa');
        textEl.innerHTML = '<span>متن کامل اصلی فارسی پس از هیدریشن</span>';
      });
    }, 200);
    Object.defineProperty(window, 'location', {
      value: {
        ...window.location,
        pathname: '/bob/status/111',
        href: 'https://x.com/bob/status/111#xclipper=fulltext&original=1',
        hash: '#xclipper=fulltext&original=1',
      },
      writable: true,
      configurable: true,
    });
    const result = new Promise<Record<string, unknown>>((resolve) => {
      runtime.sendMessage = vi.fn((msg: Record<string, unknown>) => {
        if (msg.action === 'FULL_TEXT_RESULT') resolve(msg);
      });
    });
    vi.resetModules();
    await import('../src/content/content');
    const msg = await result;
    expect(msg.tweetId).toBe('111');
    expect(msg.text).toEqual([{ type: 'text', value: 'متن کامل اصلی فارسی پس از هیدریشن' }]);
  });
});

describe('x-web SSR full-text resolution (#206)', () => {
  const wrapSsr = (payload: unknown): string =>
    `<script>($R=>$R[85].next({kind:1,result:$R[87]={kind:0,value:${JSON.stringify(JSON.stringify(payload))}}}))($R["tsr"]);</script>`;

  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    runtime.sendMessage = originalSendMessage;
  });

  it('extracts GraphQL payloads from real captured x-web SSR HTML and handles seroval escapes', () => {
    const htmlPath = resolve(__dirname, 'fixtures/xweb/xweb-article-ssr-deronin.html');
    if (existsSync(htmlPath)) {
      const payloads = extractSsrGraphqlPayloads(readFileSync(htmlPath, 'utf-8'));
      expect(payloads.length).toBeGreaterThanOrEqual(4);
    }

    // Seroval escapes single quotes and angle brackets as \' and \x3c / \x3e,
    // and malformed literals (including out-of-range \u{...}) must be skipped
    // without crashing or aborting subsequent payloads.
    const raw =
      '<script>value:"{\\"data\\":\\"\\u{FFFFFF}\\""</script>' +
      '<script>result:$R[1]={kind:0,value:"{\\"data\\":{\\"msg\\":\\"it\\\'s \\x3cb\\x3eok\\x3c/b\\x3e\\"}}"}</script>';
    expect(extractSsrGraphqlPayloads(raw)).toEqual([{ data: { msg: "it's <b>ok</b>" } }]);
  });

  it('resolves mixed Show-original and auto-translated posts from SSR HTML and leaves unavailable translations for fallback', async () => {
    const focalPayload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              __typename: 'TimelineAddEntries',
              entries: [
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '111',
                          core: { user_results: { result: { core: { name: 'A', screen_name: 'alice' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن کامل فارسی توییت دوم' } } },
                          grok_translated_post_with_availability: {
                            is_available: true,
                            data: { translation: 'Full English translation of tweet 2' },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '112',
                          core: { user_results: { result: { core: { name: 'A', screen_name: 'alice' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن کامل فارسی توییت سوم' } } },
                          grok_translated_post_with_availability: {
                            is_available: true,
                            data: { translation: 'Full English translation of tweet 3' },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '113',
                          core: { user_results: { result: { core: { name: 'A', screen_name: 'alice' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن اصلی بدون ترجمه' } } },
                          grok_translated_post_with_availability: { is_available: false },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    };
    const duplicateStubPayload = {
      data: {
        tweet_result_by_rest_id: {
          result: {
            rest_id: '112',
            core: { user_results: { result: { core: { name: 'A', screen_name: 'alice' } } } },
            note_tweet: { note_tweet_results: { result: { text: 'متن کامل فارسی توییت سوم' } } },
          },
        },
      },
    };
    const otherPayload = {
      data: {
        tweet_result_by_rest_id: {
          result: {
            rest_id: '114',
            core: { user_results: { result: { core: { name: 'B', screen_name: 'bob' } } } },
            note_tweet: { note_tweet_results: { result: { text: 'Separate post original full text' } } },
          },
        },
      },
    };

    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/alice/status/100') {
        return new Response(wrapSsr(focalPayload) + wrapSsr(duplicateStubPayload), { status: 200 });
      }
      if (url === '/carol/status/115') return new Response('', { status: 404 });
      if (url === '/bob/status/114') return new Response(wrapSsr(otherPayload), { status: 200 });
      return new Response('', { status: 404 });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const texts = await resolveFullTextFromSsr('/alice/status/100/photo/1', [
      { tweetId: '111', handle: 'alice' },
      { tweetId: '112', handle: 'alice', translated: true },
      { tweetId: '113', handle: 'alice', translated: true },
      { tweetId: '115', handle: 'carol' },
      { tweetId: '114', handle: 'bob' },
    ]);

    expect(texts.get('111')).toEqual([{ type: 'text', value: 'متن کامل فارسی توییت دوم' }]);
    // Duplicate payload without Grok data must NOT overwrite resolved English translation.
    expect(texts.get('112')).toEqual([{ type: 'text', value: 'Full English translation of tweet 3' }]);
    expect(texts.has('113')).toBe(false);
    expect(texts.has('115')).toBe(false);
    expect(texts.get('114')).toEqual([{ type: 'text', value: 'Separate post original full text' }]);
    // 113 was seen in focal SSR with is_available: false (not re-fetched);
    // 404 on 115 did not abort fetching 114.
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('fills mixed Show-original and auto-translated truncated tweets via SSR without background popup tabs', async () => {
    document.body.innerHTML = `
      <main>
        <div role="article" data-href="/bob/status/111">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/bob"><div dir="auto">Bob</div></a>
              <a href="/bob"><span dir="ltr">@bob</span></a>
            </div>
            <div class="whitespace-pre-wrap letterforms-chirp" dir="auto">
              <span>Translated preview</span> <button type="button">Show more</button>
            </div>
            <a id="_r_1_-time" href="/bob/status/111">Dec 23</a>
          </article>
        </div>
        <div role="article" data-href="/carol/status/112">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/carol"><div dir="auto">Carol</div></a>
              <a href="/carol"><span dir="ltr">@carol</span></a>
            </div>
            <div class="whitespace-pre-wrap letterforms-chirp" dir="auto" lang="fa">
              <span>پیش‌نمایش فارسی</span> <button type="button">Show more</button>
            </div>
            <a id="_r_2_-time" href="/carol/status/112">Dec 23</a>
          </article>
        </div>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div dir="auto" lang="en"><span>Agreed</span></div>
          <a href="/alice/status/222">Dec 23</a>
        </article>
      </main>`;
    Object.defineProperty(window, 'location', {
      value: { ...window.location, pathname: '/alice/status/222', href: 'https://x.com/alice/status/222', hash: '' },
      writable: true,
      configurable: true,
    });
    const ssrPayload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              __typename: 'TimelineAddEntries',
              entries: [
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '111',
                          core: { user_results: { result: { core: { name: 'Bob', screen_name: 'bob' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن فارسی باب' } } },
                          grok_translated_post_with_availability: {
                            is_available: true,
                            data: { translation: 'Bob full English translation.' },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '112',
                          core: { user_results: { result: { core: { name: 'Carol', screen_name: 'carol' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن کامل فارسی کارول.' } } },
                          grok_translated_post_with_availability: {
                            is_available: true,
                            data: { translation: 'Carol English translation.' },
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    };
    globalThis.fetch = vi.fn(async () => new Response(wrapSsr(ssrPayload), { status: 200 })) as unknown as typeof fetch;
    const send = answerFullText([]);

    const res = await extract({ singleTweet: true });
    expect(send).not.toHaveBeenCalled();
    expect(res.data!.markdown).toContain('Bob full English translation.');
    expect(res.data!.markdown).toContain('متن کامل فارسی کارول.');
    expect(res.data!.markdown).not.toContain('Carol English translation.');
    expect(res.data!.markdown).not.toContain('Show more');
  });
});

describe('truncatedTweets', () => {
  const post = (tweetId: string, extra: Partial<TweetNode> = {}): TweetNode => ({
    type: 'tweet',
    author: { name: 'A', handle: 'a' },
    date: '',
    tweetId,
    text: [{ type: 'text', value: 'x' }],
    media: [],
    ...extra,
  });

  it('finds cut-off posts in the context, quotes, and article embeds', () => {
    const doc: Document = {
      version: 1,
      metadata: { type: 'article', sourceUrl: '', tweetId: '1', author: { name: 'A', handle: 'a' }, date: '' },
      context: [post('2', { truncated: true })],
      body: {
        type: 'article',
        children: [
          post('3', { quotedTweet: post('4', { truncated: true }) }),
          { type: 'blockquote', children: [post('5', { truncated: true })] },
        ],
      },
    };
    expect(truncatedTweets(doc).map((t) => t.tweetId)).toEqual(['2', '4', '5']);
  });

  it('marks a cut-off post in the PDF too', () => {
    const doc: Document = {
      version: 1,
      metadata: { type: 'tweet', sourceUrl: '', tweetId: '9', author: { name: 'A', handle: 'a' }, date: '' },
      body: post('9', { truncated: true }),
    };
    expect(renderPdfHtml(doc)).toContain('x… <a href="https://x.com/a/status/9">Show more</a>');
  });
});

describe('domToAstWithHints', () => {
  it('returns translatedIds for truncated auto-translated tweets and quotes while keeping domToAst identical and JSON-serializable', () => {
    document.body.innerHTML = `
      <main>
        <div role="article" data-href="/bob/status/111">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/bob"><div dir="auto">Bob</div></a>
              <a href="/bob"><span dir="ltr">@bob</span></a>
            </div>
            <div class="whitespace-pre-wrap letterforms-chirp" dir="auto">
              <span>Translated preview</span> <button type="button">Show more</button>
            </div>
            <div role="link" data-href="/dave/status/113">
              <article>
                <div data-anchor-to-hovered-child="">
                  <a href="/dave"><div dir="auto">Dave</div></a>
                  <a href="/dave"><span dir="ltr">@dave</span></a>
                </div>
                <div class="whitespace-pre-wrap letterforms-chirp" dir="auto">
                  <span>Translated quote preview</span> <button type="button">Show more</button>
                </div>
              </article>
            </div>
            <a id="_r_1_-time" href="/bob/status/111">Dec 23</a>
          </article>
        </div>
        <div role="article" data-href="/carol/status/112">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/carol"><div dir="auto">Carol</div></a>
              <a href="/carol"><span dir="ltr">@carol</span></a>
            </div>
            <div class="whitespace-pre-wrap letterforms-chirp" dir="auto" lang="fa">
              <span>پیش‌نمایش فارسی</span> <button type="button">Show more</button>
            </div>
            <a id="_r_2_-time" href="/carol/status/112">Dec 23</a>
          </article>
        </div>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div class="whitespace-pre-wrap letterforms-chirp" dir="auto">
            <span>Full auto-translated focal post (not truncated)</span>
          </div>
          <a href="/alice/status/222">Dec 23</a>
        </article>
      </main>`;
    Object.defineProperty(window, 'location', {
      value: { ...window.location, pathname: '/alice/status/222', href: 'https://x.com/alice/status/222', hash: '' },
      writable: true,
      configurable: true,
    });

    const { doc, translatedIds } = domToAstWithHints({ singleTweet: true });
    expect([...translatedIds].sort()).toEqual(['111', '113']);
    expect(doc).toEqual(domToAst({ singleTweet: true }));
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });

  it('collects translatedIds for truncated auto-translated tweets embedded inside articles', () => {
    document.body.innerHTML = `
      <main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <h1 data-article-part="title">Article Title</h1>
          <div data-article-part="body">
            <div class="x-article-body">
              <div class="my-6">
                <div role="link" data-href="/i/web/status/333">
                  <article>
                    <div data-anchor-to-hovered-child="">
                      <a href="/bob"><div dir="auto">Bob</div></a>
                      <a href="/bob"><span dir="ltr">@bob</span></a>
                    </div>
                    <div class="whitespace-pre-wrap letterforms-chirp" dir="auto">
                      <span>Embedded translated preview</span> <button type="button">Show more</button>
                    </div>
                    <a href="/bob/status/333">Dec 23</a>
                  </article>
                </div>
              </div>
            </div>
          </div>
          <a href="/alice/status/444"><time datetime="2026-12-23T00:00:00.000Z">Dec 23</time></a>
        </article>
      </main>`;
    Object.defineProperty(window, 'location', {
      value: { ...window.location, pathname: '/alice/status/444', href: 'https://x.com/alice/status/444', hash: '' },
      writable: true,
      configurable: true,
    });

    const { doc, translatedIds } = domToAstWithHints();
    expect([...translatedIds]).toEqual(['333']);
    expect(doc).toEqual(domToAst());
  });
});
