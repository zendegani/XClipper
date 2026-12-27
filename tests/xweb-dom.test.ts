import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { extract } from '../src/content/content';
import { postProcess } from '../src/shared/post-process';
import {
  closestPostArticle,
  findActionBar,
  getStatusUrl,
  getTweetStatusId,
  queryPostArticles,
  snowflakeToIso,
} from '../src/content/dom';
import type { ArticleNode, ThreadNode, TweetNode } from '../src/ast/types';

const VOLATILE_FIELDS = ['likes', 'reposts', 'replies', 'bookmarks', 'views', 'date'];

function normalizeMd(md: string): string {
  let out = md;
  for (const f of VOLATILE_FIELDS) {
    out = out.replace(new RegExp(`^${f}:.*$`, 'm'), `${f}: <ignored>`);
  }
  return out.replace(/[ \t]+$/gm, '').replace(/\n+$/, '\n');
}

function setPage(html: string, url: string): void {
  const dom = new JSDOM(html, { url });
  document.documentElement.replaceWith(
    dom.window.document.documentElement.cloneNode(true) as HTMLElement
  );
  const path = new URL(url).pathname;
  Object.defineProperty(window, 'location', {
    value: { ...window.location, pathname: path, href: url, hash: '' },
    writable: true,
    configurable: true,
  });
}

describe('x-web DOM extraction (synthetic)', () => {
  it('decodes Snowflake status IDs to UTC ISO timestamps', () => {
    expect(snowflakeToIso('2039735446628925907')).toBe('2026-04-02T16:03:21.000Z');
    expect(snowflakeToIso('unknown')).toBeNull();
  });

  it('extracts a focal tweet with video + photo, ignoring video role=group for engagement', async () => {
    setPage(
      `<main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div class="x-avatar"><img alt="@alice" src="https://pbs.twimg.com/profile_images/1/a.jpg"></div></a>
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div dir="auto" lang="en"><span>Hello world </span><a href="/bob">@Bob</a></div>
          <div aria-label="Video" role="group">
            <video poster="https://pbs.twimg.com/tweet_video_thumb/ABC123?format=jpg&name=large"></video>
            <img alt="Video thumbnail" src="https://pbs.twimg.com/tweet_video_thumb/ABC123?format=jpg&name=large">
          </div>
          <a data-engagement-action="media" href="/alice/status/2039735446628925907/photo/1">
            <img alt="A diagram" src="https://pbs.twimg.com/media/IMG1?format=jpg&name=medium">
          </a>
          <a href="/alice/status/2039735446628925907">4:03 PM · Apr 2, 2026</a>
          <div role="group" aria-label="10 replies, 20 reposts, 30 likes, 40 bookmarks, 500 views">
            <div data-engagement-action="reply">10</div>
          </div>
        </article>
      </main>`,
      'https://x.com/alice/status/2039735446628925907'
    );

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success).toBe(true);
    const doc = res.data!.body!;
    expect(doc.metadata.type).toBe('tweet');
    expect(doc.metadata.author).toEqual({ name: 'Alice', handle: 'alice' });
    expect(doc.metadata.date).toBe('2026-04-02T16:03:21.000Z');
    expect(doc.metadata.engagement).toEqual({
      replies: 10,
      reposts: 20,
      likes: 30,
      bookmarks: 40,
      views: 500,
    });
    const body = doc.body as TweetNode;
    expect(body.media).toEqual([
      {
        kind: 'video',
        url: 'https://pbs.twimg.com/tweet_video_thumb/ABC123.jpg',
        posterUrl: 'https://pbs.twimg.com/tweet_video_thumb/ABC123.jpg',
      },
      {
        kind: 'image',
        url: 'https://pbs.twimg.com/media/IMG1?format=jpg&name=large',
        alt: 'A diagram',
      },
    ]);
    expect(findActionBar(document)?.getAttribute('aria-label')).toContain('30 likes');
  });

  it('canonicalizes ?format=webp video posters to .jpg (pbs.twimg.com 404s on .webp paths)', async () => {
    setPage(
      `<main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/SoyKokii"><div dir="auto">Koki</div></a>
            <a href="/SoyKokii"><span dir="ltr">@SoyKokii</span></a>
          </div>
          <div dir="auto"><span>Street Fighter fight video</span></div>
          <div aria-label="Video" role="group">
            <video poster="https://pbs.twimg.com/amplify_video_thumb/2135459200000000000/img/6Wf5m3Ytgm7SMulQ?format=webp&name=medium"></video>
            <img alt="Video thumbnail" src="https://pbs.twimg.com/amplify_video_thumb/2135459200000000000/img/6Wf5m3Ytgm7SMulQ?format=webp&name=medium">
          </div>
          <div aria-label="Video" role="group">
            <video poster="https://pbs.twimg.com/amplify_video_thumb/2135459200000000001/img/PNGTHUMB?format=png&name=medium"></video>
          </div>
          <a href="/SoyKokii/status/2135459427205451922">7:36 PM · Dec 22, 2026</a>
        </article>
      </main>`,
      'https://x.com/SoyKokii/status/2135459427205451922'
    );

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success).toBe(true);
    const body = res.data!.body!.body as TweetNode;
    expect(body.media).toEqual([
      {
        kind: 'video',
        url: 'https://pbs.twimg.com/amplify_video_thumb/2135459200000000000/img/6Wf5m3Ytgm7SMulQ.jpg',
        posterUrl: 'https://pbs.twimg.com/amplify_video_thumb/2135459200000000000/img/6Wf5m3Ytgm7SMulQ.jpg',
      },
      {
        kind: 'video',
        url: 'https://pbs.twimg.com/amplify_video_thumb/2135459200000000001/img/PNGTHUMB.png',
        posterUrl: 'https://pbs.twimg.com/amplify_video_thumb/2135459200000000001/img/PNGTHUMB.png',
      },
    ]);
  });

  it('extracts a thread, reply context, promoted skip, and Show more truncation', async () => {
    setPage(
      `<main>
        <div role="article" data-href="/carol/status/2039735400000000001">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/carol"><div dir="auto">Carol</div></a>
              <a href="/carol"><span dir="ltr">@carol</span></a>
            </div>
            <div dir="auto" lang="en"><span>Long parent post cut off</span> <button type="button">Show more</button></div>
            <a id="_r_1_-time" href="/carol/status/2039735400000000001">Apr 2</a>
          </article>
        </div>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div dir="auto" lang="en"><span>Part 1</span></div>
          <a href="/alice/status/2039735446628925907">4:03 PM · Apr 2, 2026</a>
        </article>
        <div role="article" data-href="/sponsor/status/2039735447000000000">
          <article role="none">
            <span id="_r_ad_-promoted">Ad</span>
            <div data-anchor-to-hovered-child="">
              <a href="/sponsor"><div dir="auto">Sponsor</div></a>
              <a href="/sponsor"><span dir="ltr">@sponsor</span></a>
            </div>
            <div dir="auto" lang="en"><span>Buy now</span></div>
          </article>
        </div>
        <div role="article" data-href="/alice/status/2039735449829203971">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/alice"><div dir="auto">Alice</div></a>
              <a href="/alice"><span dir="ltr">@alice</span></a>
            </div>
            <div dir="auto" lang="en"><span>Part 2</span></div>
            <a id="_r_2_-time" href="/alice/status/2039735449829203971">Apr 2</a>
          </article>
        </div>
        <div role="article" data-href="/bob/status/2039743346642403613">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/bob"><div dir="auto">Bob</div></a>
              <a href="/bob"><span dir="ltr">@bob</span></a>
            </div>
            <div dir="auto" lang="en"><span>Nice thread!</span></div>
            <a id="_r_3_-time" href="/bob/status/2039743346642403613">Apr 2</a>
          </article>
        </div>
      </main>`,
      'https://x.com/alice/status/2039735446628925907'
    );

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success).toBe(true);
    const doc = res.data!.body!;
    expect(doc.metadata.type).toBe('thread');
    expect(doc.context).toHaveLength(1);
    expect(doc.context![0].truncated).toBe(true);
    expect(res.data!.markdown).toContain('Long parent post cut off… [Show more](https://x.com/carol/status/2039735400000000001)');
    const thread = doc.body as ThreadNode;
    expect(thread.tweets).toHaveLength(2);
    expect(thread.tweets.map((t) => t.tweetId)).toEqual([
      '2039735446628925907',
      '2039735449829203971',
    ]);
  });

  it('extracts a nested quoted tweet without treating it as a top-level article', async () => {
    setPage(
      `<main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div dir="auto" lang="en"><span>Great launch</span></div>
          <div role="link" data-href="/claudeai/status/2053940934736228454">
            <a aria-hidden="true" class="absolute inset-0 pointer-events-none" href="/claudeai/status/2053940934736228454" tabindex="-1"></a>
            <article class="flex flex-col gap-1">
              <div data-anchor-to-hovered-child="">
                <a href="/claudeai"><div dir="auto">Claude</div></a>
                <a href="/claudeai"><span dir="ltr">@claudeai</span></a>
              </div>
              <a href="/claudeai/status/2053940934736228454">May 11</a>
              <div dir="auto" lang="en"><span>New in Claude Code</span></div>
            </article>
          </div>
          <a href="/alice/status/2053982327123132846">May 11</a>
        </article>
      </main>`,
      'https://x.com/alice/status/2053982327123132846'
    );

    expect(queryPostArticles()).toHaveLength(1);
    const outer = queryPostArticles()[0];
    expect(getTweetStatusId(outer)).toBe('2053982327123132846');
    expect(getStatusUrl(outer)).toBe('https://x.com/alice/status/2053982327123132846');
    const nestedSpan = document.querySelector('article article span');
    expect(closestPostArticle(nestedSpan)).toBe(outer);

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const body = res.data!.body!.body as TweetNode;
    expect(body.tweetId).toBe('2053982327123132846');
    expect(body.quotedTweet?.author).toEqual({ name: 'Claude', handle: 'claudeai' });
    expect(body.quotedTweet?.tweetId).toBe('2053940934736228454');
    expect(res.data!.markdown).toContain('> **Claude (@claudeai)**');
    expect(res.data!.markdown).toContain('> New in Claude Code');

    const single = await extract({ includeMetadata: true, fullText: false, singleTweet: true });
    expect(single.success, single.success ? '' : single.error).toBe(true);
    expect((single.data!.body!.body as TweetNode).tweetId).toBe('2053982327123132846');
  });

  it('ignores inline tweet links and video attribution pills when resolving focal status ID', async () => {
    setPage(
      `<main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div dir="auto" lang="en"><span>See </span><a href="/other/status/1111111111111111111">other post</a></div>
          <div role="group" aria-label="Video">
            <div inert="">
              <a href="/orig/status/2222222222222222222">OrigAuthor</a>
            </div>
            <video poster="https://pbs.twimg.com/amplify_video_thumb/1/img/abc?format=jpg&name=medium"></video>
          </div>
          <a href="/alice/status/2093051617721647434">7:02 PM · Aug 27, 2026</a>
        </article>
        <div role="article" data-href="/bob/status/2093051999999999999">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/bob"><div dir="auto">Bob</div></a>
              <a href="/bob"><span dir="ltr">@bob</span></a>
            </div>
            <div role="link" data-href="/alice/status/2093051617721647434">
              <a aria-hidden="true" href="/alice/status/2093051617721647434" tabindex="-1"></a>
              <article><div dir="auto" lang="en">Quoted focal</div></article>
            </div>
            <a id="_r_1_-time" href="/bob/status/2093051999999999999">Aug 27</a>
          </article>
        </div>
      </main>`,
      'https://x.com/alice/status/2093051617721647434'
    );

    const [focal, reply] = queryPostArticles();
    expect(getTweetStatusId(focal)).toBe('2093051617721647434');
    expect(getStatusUrl(focal)).toBe('https://x.com/alice/status/2093051617721647434');
    // Reply quoting the focal post must NOT be mistaken for the focal post.
    expect(getTweetStatusId(reply)).toBe('2093051999999999999');
    expect(getStatusUrl(reply)).toBe('https://x.com/bob/status/2093051999999999999');

    const res = await extract({ includeMetadata: true, fullText: false, singleTweet: true });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    expect((res.data!.body!.body as TweetNode).tweetId).toBe('2093051617721647434');
  });

  it('extracts an x-web poll and link card', async () => {
    setPage(
      `<main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div dir="auto" lang="en"><span>Pick one</span></div>
          <div class="flex flex-col gap-3">
            <div role="list">
              <div role="listitem">
                <div style="--poll-choice-share: 0.4;">
                  <span aria-hidden="true" data-label="Option A"></span>
                  <span>Option A</span>
                  <span class="sr-only">40%</span>
                  <span aria-hidden="true"><span>4</span><span>0</span><span>%</span></span>
                </div>
              </div>
              <div role="listitem">
                <div style="--poll-choice-share: 0.6;">
                  <span aria-hidden="true" data-label="Option B"></span>
                  <span>Option B</span>
                  <span class="sr-only">60%</span>
                  <span aria-hidden="true"><span>6</span><span>0</span><span>%</span></span>
                </div>
              </div>
            </div>
            <div><div class="x-middot-group"><span>100 votes</span><span>Final results</span></div></div>
          </div>
          <div class="flex flex-col gap-1">
            <a href="https://example.com" target="_blank">
              <img alt="Card image" src="https://pbs.twimg.com/media/CARD1?format=jpg&name=medium">
              <div>Example Title</div>
            </a>
            <a href="https://example.com" target="_blank"><div>From example.com</div></a>
          </div>
          <a href="/alice/status/2058898207304733029">May 25</a>
        </article>
      </main>`,
      'https://x.com/alice/status/2058898207304733029'
    );

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success).toBe(true);
    const body = res.data!.body!.body as TweetNode;
    expect(body.poll).toEqual({
      type: 'poll',
      choices: [
        { label: 'Option A', percent: 40 },
        { label: 'Option B', percent: 60 },
      ],
      footer: '100 votes · Final results',
    });
    expect(body.linkCard).toEqual({
      type: 'linkCard',
      url: 'https://example.com/',
      title: 'Example Title',
      domain: 'example.com',
      imageUrl: 'https://pbs.twimg.com/media/CARD1?format=jpg&name=large',
    });
    expect(body.media).toEqual([]);
  });

  it('extracts an x-web article with semantic HTML, code block, table, and embedded tweet', async () => {
    setPage(
      `<main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <a data-article-part="cover" href="/alice/article/2074208949205881033/media/1">
            <img alt="Article cover image" src="https://pbs.twimg.com/media/COVER?format=jpg&name=medium">
          </a>
          <h1 data-article-part="title">My Article</h1>
          <div data-article-part="body">
            <style>.x-article-body {}</style>
            <div class="x-article-body">
              <div class="contents">
                <p>Intro with <b><strong>bold</strong></b> text.</p>
                <h3>Section One</h3>
                <hr>
                <ul><li>Item A</li><li>Item B</li></ul>
                <table><tbody><tr><th>Col</th></tr><tr><td>Val</td></tr></tbody></table>
              </div>
              <div class="x-article-code" data-language="ts">
                <span>ts</span>
                <pre><code>const x = 1;</code></pre>
              </div>
              <div class="my-6">
                <div role="link" data-href="/i/web/status/2071293386724982947">
                  <article>
                    <div data-anchor-to-hovered-child="">
                      <a href="/bob"><div dir="auto">Bob</div></a>
                      <a href="/bob"><span dir="ltr">@bob</span></a>
                    </div>
                    <div dir="auto" lang="en"><span>Embedded post</span></div>
                    <a href="/bob/status/2071293386724982947">Jun 28</a>
                    <div role="group" aria-label="999 likes"><div data-engagement-action="like">999</div></div>
                  </article>
                </div>
              </div>
            </div>
          </div>
          <a href="/alice/status/2074208949205881033">Jul 6</a>
          <div role="group" aria-label="5 likes"><div data-engagement-action="like">5</div></div>
        </article>
      </main>`,
      'https://x.com/alice/status/2074208949205881033'
    );

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success).toBe(true);
    const doc = res.data!.body!;
    expect(doc.metadata.type).toBe('article');
    expect(doc.metadata.title).toBe('My Article');
    // Must read outer article's engagement (5 likes), not embedded tweet's (999 likes).
    expect(doc.metadata.engagement).toEqual({ likes: 5 });
    const art = doc.body as ArticleNode;
    expect(art.banner?.url).toBe('https://pbs.twimg.com/media/COVER?format=jpg&name=large');
    expect(res.data!.markdown).toContain('Intro with **bold** text.');
    expect(res.data!.markdown).toContain('## Section One');
    expect(res.data!.markdown).toContain('```ts\nconst x = 1;\n```');
    expect(res.data!.markdown).toContain('> **Bob (@bob)**');
    expect(res.data!.markdown).toContain('> Embedded post');
  });

  it('extracts auto-translated x-web focal, quoted, and timeline posts without lang (#206)', async () => {
    setPage(
      `<main>
        <article class="flex flex-col gap-1">
          <div data-anchor-to-hovered-child="">
            <a href="/alice"><div dir="auto" class="font-semibold truncate">Alice</div></a>
            <a href="/alice"><span dir="ltr">@alice</span></a>
          </div>
          <div class="flex items-center">
            <span>Translated from Persian</span>
            <button type="button"><span>Show original</span></button>
          </div>
          <div class="max-w-full text-lead font-normal text-primary whitespace-pre-wrap letterforms-chirp wrap-anywhere" dir="auto">
            <span>This design is so beautiful. See </span><a href="/other/status/1111111111111111111">other post</a>
          </div>
          <div class="flex items-center gap-1">
            <span role="status">Rate this translation:</span>
          </div>
          <div role="link" data-href="/bob/status/2135416391935123816">
            <a aria-hidden="true" class="absolute inset-0 pointer-events-none" href="/bob/status/2135416391935123816" tabindex="-1"></a>
            <article>
              <div data-anchor-to-hovered-child="">
                <div dir="auto" class="font-semibold truncate">Bob</div>
                <span dir="ltr">@bob</span>
              </div>
              <div class="flex items-center">
                <span>Translated from Persian</span>
                <button type="button"><span>Show original</span></button>
              </div>
              <div class="max-w-full text-body font-normal text-primary line-clamp-5 whitespace-pre-wrap letterforms-chirp wrap-anywhere" dir="auto">
                <span>I built this website for a painter.</span>
              </div>
            </article>
          </div>
          <a href="/alice/status/2135615101432705073">6:54 AM · Dec 23, 2026</a>
        </article>
        <div role="article" data-href="/alice/status/2135615200000000000">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/alice"><div dir="auto" class="font-semibold truncate">Alice</div></a>
              <a href="/alice"><span dir="ltr">@alice</span></a>
            </div>
            <div dir="auto">
              <span>Translated from Arabic</span>
              <div dir="auto"><span id="_r_2_-text"><span>Follow-up matched via -text id.</span></span></div>
            </div>
            <a id="_r_2_-time" href="/alice/status/2135615200000000000">Dec 23</a>
          </article>
        </div>
        <div role="article" data-href="/alice/status/2135615300000000000">
          <article role="none">
            <div data-anchor-to-hovered-child="">
              <a href="/alice"><div dir="auto" class="font-semibold truncate">Alice</div></a>
              <a href="/alice"><span dir="ltr">@alice</span></a>
            </div>
            <div aria-hidden="true" dir="auto" class="letterforms-chirp">Post your reply</div>
            <a data-engagement-action="media" href="/alice/status/2135615300000000000/photo/1">
              <img alt="Image" src="https://pbs.twimg.com/media/ONLYIMG?format=jpg&name=medium">
            </a>
            <a id="_r_3_-time" href="/alice/status/2135615300000000000">Dec 23</a>
          </article>
        </div>
      </main>`,
      'https://x.com/alice/status/2135615101432705073'
    );

    const [focal] = queryPostArticles();
    expect(getTweetStatusId(focal)).toBe('2135615101432705073');

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const thread = res.data!.body!.body as ThreadNode;
    expect(thread.tweets).toHaveLength(3);
    expect(thread.tweets[0].quotedTweet?.author.handle).toBe('bob');
    expect(thread.tweets[2].text).toEqual([]);
    expect(res.data!.markdown).toContain('This design is so beautiful.');
    expect(res.data!.markdown).toContain('> **Bob (@bob)**');
    expect(res.data!.markdown).toContain('> I built this website for a painter.');
    expect(res.data!.markdown).toContain('Follow-up matched via -text id.');
    expect(res.data!.markdown).not.toContain('Translated from Persian');
    expect(res.data!.markdown).not.toContain('Translated from Arabic');
    expect(res.data!.markdown).not.toContain('Show original');
    expect(res.data!.markdown).not.toContain('Rate this translation');
    expect(res.data!.markdown).not.toContain('Post your reply');
  });

  it('resolves permalinks via data-xclipper-href, -time ids, /analytics, and permalink URL bar', () => {
    setPage(
      `<main>
        <article data-xclipper-href="/alice/status/2039735446628925907">
          <div dir="auto" lang="en">Detached rehydrated clone</div>
        </article>
        <article>
          <a href="/other/status/1111111111111111111">Earlier bare link</a>
          <a id="_r_5_-time" href="/bob/status/2039735449829203971">Apr 2</a>
        </article>
        <article>
          <a href="/other/status/1111111111111111111/photo/1">Photo</a>
          <a href="/carol/status/2039743346642403613/analytics">Views</a>
        </article>
        <article>
          <div role="link">
            <a href="/quoted/status/9999999999999999999" role="link"><time datetime="2026-04-01T00:00:00.000Z">Apr 1</time></a>
          </div>
          <a href="/dave/status/1/photo/1" role="link">Focal photo</a>
        </article>
        <article>
          <a href="/eve/status/10" role="link"><time datetime="2026-04-02T00:00:00.000Z">Apr 2</time></a>
        </article>
        <article>
          <div role="link">
            <a href="/dave/status/1/photo/1" role="link">Legacy quote of focal</a>
          </div>
          <a href="/frank/status/2" role="link"><time datetime="2026-04-02T00:00:00.000Z">Apr 2</time></a>
        </article>
        <article>
          <div role="link" data-href="/i/web/status/2071293386724982947">
            <article>
              <div dir="auto" lang="en">See <a href="/other/status/1111111111111111111">other</a></div>
            </article>
          </div>
          <a href="/grace/status/3">Apr 2</a>
        </article>
      </main>`,
      'https://x.com/dave/status/1'
    );

    const [
      cloned,
      withTimeId,
      withAnalytics,
      focalWithEarlierQuote,
      replyWithPrefixId,
      legacyReplyQuotingFocal,
      outerWithEmbeddedIWeb,
    ] = queryPostArticles();
    const embeddedIWeb = outerWithEmbeddedIWeb.querySelector('article')!;

    expect(getStatusUrl(cloned)).toBe('https://x.com/alice/status/2039735446628925907');
    expect(getTweetStatusId(cloned)).toBe('2039735446628925907');

    expect(getStatusUrl(withTimeId)).toBe('https://x.com/bob/status/2039735449829203971');
    expect(getTweetStatusId(withTimeId)).toBe('2039735449829203971');

    expect(getStatusUrl(withAnalytics)).toBe('https://x.com/carol/status/2039743346642403613');
    expect(getTweetStatusId(withAnalytics)).toBe('2039743346642403613');

    // On /dave/status/1, the URL bar wins over an earlier quoted link in the focal article,
    // without falsely matching a reply whose numeric id starts with "1" (/eve/status/10)
    // or a legacy reply quoting the focal post inside a [role="link"] card.
    expect(getStatusUrl(focalWithEarlierQuote)).toBe('https://x.com/dave/status/1');
    expect(getTweetStatusId(focalWithEarlierQuote)).toBe('1');
    expect(getStatusUrl(replyWithPrefixId)).toBe('https://x.com/eve/status/10');
    expect(getTweetStatusId(replyWithPrefixId)).toBe('10');
    expect(getStatusUrl(legacyReplyQuotingFocal)).toBe('https://x.com/frank/status/2');
    expect(getTweetStatusId(legacyReplyQuotingFocal)).toBe('2');

    // A nested /i/web/status/<id> wrapper preserves its id and refuses unrelated links.
    expect(getStatusUrl(embeddedIWeb)).toBeNull();
    expect(getTweetStatusId(embeddedIWeb)).toBe('2071293386724982947');
  });
});

describe('x-web DOM extraction (captured logged-in HTML)', () => {
  const xwebDir = resolve(__dirname, 'fixtures/xweb');
  const fixturesDir = resolve(__dirname, 'fixtures');

  it('matches GoogleDeepMind thread snapshot on logged-in xweb-thread.html', async () => {
    const htmlPath = resolve(xwebDir, 'xweb-thread.html');
    if (!existsSync(htmlPath)) return;
    const expected = readFileSync(resolve(fixturesDir, 'GoogleDeepMind-2039735446628925907.md'), 'utf-8');
    setPage(readFileSync(htmlPath, 'utf-8'), 'https://x.com/GoogleDeepMind/status/2039735446628925907');

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const processed = postProcess(res.data!, { includeMetadata: true, downloadImages: false });
    // x-web lowercases mention anchor text (@huggingface vs @HuggingFace);
    // everything else must match the legacy snapshot byte-for-byte.
    expect(normalizeMd(processed.markdown).toLowerCase()).toBe(normalizeMd(expected).toLowerCase());
  });

  it('matches DeRonin_ article snapshot on logged-in xweb-article.html', async () => {
    const htmlPath = resolve(xwebDir, 'xweb-article.html');
    if (!existsSync(htmlPath)) return;
    const expected = readFileSync(resolve(fixturesDir, 'DeRonin_-2076690611399176506.md'), 'utf-8');
    setPage(readFileSync(htmlPath, 'utf-8'), 'https://x.com/DeRonin_/status/2076690611399176506');

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const processed = postProcess(res.data!, { includeMetadata: true, downloadImages: false });
    // Normalize two upstream x-web HTML changes vs the legacy capture:
    // 1) x-web renders article media as direct `.png`/`.jpg` instead of `?format=ext&name=large`.
    // 2) x-web no longer wraps dollar ranges ($1-5k) in bogus cashtag links.
    const normXwebDiffs = (s: string) =>
      normalizeMd(s)
        .replace(/(\/media\/[A-Za-z0-9_-]+)\?format=([a-z0-9]+)&name=\w+/g, '$1.$2')
        .replace(/\[\*\*(\$\d[^*\]]+)\*\*\]\(https:\/\/x\.com\/search\?q=%24[^)]+\)/g, '**$1**')
        .replace(/\[(\$\d[^\]]+)\]\(https:\/\/x\.com\/search\?q=%24[^)]+\)/g, '$1')
        .replace(/\*\*\s+\*\*/g, ' ')
        .replace(/\*\*\*\*/g, '');
    expect(normXwebDiffs(processed.markdown)).toBe(normXwebDiffs(expected));
  });

  it('harvests all top-level bookmarked status URLs on logged-in xweb-bookmarks.html', () => {
    const htmlPath = resolve(xwebDir, 'xweb-bookmarks.html');
    if (!existsSync(htmlPath)) return;
    setPage(readFileSync(htmlPath, 'utf-8'), 'https://x.com/i/bookmarks');

    const articles = queryPostArticles();
    const urls = articles.map((a) => getStatusUrl(a)).filter((u): u is string => !!u);
    expect(articles.length).toBeGreaterThanOrEqual(8);
    expect(urls.length).toBe(articles.length);
    expect(urls).toContain('https://x.com/DeRonin_/status/2076690611399176506');
    expect(urls).toContain('https://x.com/gregpr07/status/2093051617721647434');
    // Must NOT return the quoted tweet's URL as a top-level bookmarked item.
    expect(urls).not.toContain('https://x.com/vercel/status/2092999180780556643');
  });

  it('extracts focal quote+video post (gregpr07/2093051617721647434) without FOCAL_NOT_FOUND', async () => {
    const htmlPath = resolve(xwebDir, 'xweb-quote-video-gregpr07.html');
    if (!existsSync(htmlPath)) return;
    setPage(readFileSync(htmlPath, 'utf-8'), 'https://x.com/gregpr07/status/2093051617721647434');

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const doc = res.data!.body!;
    expect(doc.metadata.tweetId).toBe('2093051617721647434');
    expect(doc.metadata.author.handle).toBe('gregpr07');
    const body = doc.body as TweetNode;
    expect(body.tweetId).toBe('2093051617721647434');
    expect(body.quotedTweet?.author.handle).toBe('vercel');
    expect(body.quotedTweet?.tweetId).toBe('2092999180780556643');
    expect(body.media.some((m) => m.kind === 'video')).toBe(true);

    const single = await extract({ includeMetadata: true, fullText: false, singleTweet: true });
    expect(single.success, single.success ? '' : single.error).toBe(true);
    expect((single.data!.body!.body as TweetNode).tweetId).toBe('2093051617721647434');
  });

  it('extracts focal quote+article-card post (neural_avb/2061918166566195329) without FOCAL_NOT_FOUND', async () => {
    const htmlPath = resolve(xwebDir, 'xweb-quote-article-neural_avb.html');
    if (!existsSync(htmlPath)) return;
    setPage(readFileSync(htmlPath, 'utf-8'), 'https://x.com/neural_avb/status/2061918166566195329');

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const doc = res.data!.body!;
    expect(doc.metadata.tweetId).toBe('2061918166566195329');
    expect(doc.metadata.author.handle).toBe('neural_avb');
    const body = doc.body as TweetNode;
    expect(body.tweetId).toBe('2061918166566195329');
    expect(body.media.some((m) => m.kind === 'image')).toBe(true);
    expect(body.quotedTweet?.author.handle).toBe('trq212');
    expect(body.quotedTweet?.tweetId).toBe('2061907337154367865');
    expect(body.quotedTweet?.articleCard?.title).toContain('harness for every task');

    const single = await extract({ includeMetadata: true, fullText: false, singleTweet: true });
    expect(single.success, single.success ? '' : single.error).toBe(true);
    expect((single.data!.body!.body as TweetNode).tweetId).toBe('2061918166566195329');
  });

  it('extracts auto-translated focal and quoted post (_ArshiaGerami_/2135615101432705073, #206)', async () => {
    const htmlPath = resolve(xwebDir, 'xweb-auto-translated-arshia.html');
    if (!existsSync(htmlPath)) return;
    setPage(readFileSync(htmlPath, 'utf-8'), 'https://x.com/_ArshiaGerami_/status/2135615101432705073');

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const doc = res.data!.body!;
    expect(doc.metadata.tweetId).toBe('2135615101432705073');
    expect(doc.metadata.author.handle).toBe('_ArshiaGerami_');
    const body = doc.body as TweetNode;
    expect(body.tweetId).toBe('2135615101432705073');
    expect(body.quotedTweet?.author.handle).toBe('Hamedstn');
    expect(res.data!.markdown).toContain('This website’s design is so beautiful.');
    expect(res.data!.markdown).toContain('I wish I had one like this for my photos.');
    expect(res.data!.markdown).toContain('I had the chance to build a website');
    expect(res.data!.markdown).not.toContain('Translated from Persian');
    expect(res.data!.markdown).not.toContain('Show original');
    expect(res.data!.markdown).not.toContain('Rate this translation');
  });

  it('preserves mixed Show-original and auto-translated tweets in captured thread (#206)', async () => {
    const htmlPath = resolve(xwebDir, 'xweb-show-original.html');
    if (!existsSync(htmlPath)) return;
    setPage(readFileSync(htmlPath, 'utf-8'), 'https://x.com/Loc0m0/status/2092275925123838343');

    const res = await extract({ includeMetadata: true, fullText: false });
    expect(res.success, res.success ? '' : res.error).toBe(true);
    const thread = res.data!.body!.body as ThreadNode;
    // 1st, 2nd, 4th tweets were clicked "Show original" (Persian); 3rd and 5th-8th remain English.
    expect(res.data!.markdown).toContain('بلند بلند فکر کردن');
    expect(res.data!.markdown).toContain('۱) معرفی: حیطه کارهای من با AI');
    expect(res.data!.markdown).toContain('2) Paradigm-Shifting Parameters');
    expect(res.data!.markdown).toContain('۳) صندلی جدید');
    expect(res.data!.markdown).toContain('4) And the future');
    expect(thread.tweets.length).toBeGreaterThanOrEqual(8);
  });
});
