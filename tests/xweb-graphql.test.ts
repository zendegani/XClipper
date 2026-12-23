import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseTimelinePage } from '../src/graphql/timeline';
import {
  extractArticlePayload,
  flattenTweetDetail,
  tweetDetailEmbeddedTweetIds,
  tweetDetailNeedsArticleBody,
  tweetDetailToDocument,
} from '../src/graphql/tweet-detail';
import {
  articleEmbeddedTweetIds,
  jsonToAst,
  jsonToTweetNode,
  repliesToAnotherAuthor,
  repostOriginal,
  tweetCreatedAtMs,
} from '../src/graphql/json-to-ast';
import { renderMarkdown } from '../src/ast/render-markdown';
import type { ArticleNode, TweetNode } from '../src/ast/types';

function extractRelayPayloads(htmlPath: string): unknown[] {
  const html = readFileSync(htmlPath, 'utf-8');
  const out: unknown[] = [];
  for (const m of html.matchAll(/value:"(\{\\"data\\"(?:[^"\\]|\\.)*)"/g)) {
    out.push(JSON.parse(JSON.parse(`"${m[1]}"`)));
  }
  return out;
}

describe('x-web GraphQL envelope & schema (synthetic)', () => {
  it('parses x-web timeline envelopes (__typename, entry_id, content, cursor_type)', () => {
    const raw = {
      data: {
        bookmarks_timeline: {
          timeline: {
            instructions: [
              { __typename: 'TimelineClearCache' },
              {
                __typename: 'TimelineAddEntries',
                entries: [
                  {
                    entry_id: 'tweet-101',
                    content: {
                      __typename: 'TimelineTimelineItem',
                      content: {
                        __typename: 'TimelineTweet',
                        tweet_results: { result: { rest_id: '101' } },
                      },
                    },
                  },
                  {
                    entry_id: 'profile-conversation-102',
                    content: {
                      __typename: 'TimelineTimelineModule',
                      items: [
                        {
                          entry_id: 'profile-conversation-102-tweet-102',
                          item: {
                            __typename: 'TimelineTimelineItem',
                            content: {
                              __typename: 'TimelineTweet',
                              tweet_results: { result: { rest_id: '102' } },
                            },
                          },
                        },
                      ],
                    },
                  },
                  {
                    entry_id: 'cursor-bottom-999',
                    content: {
                      __typename: 'TimelineTimelineCursor',
                      cursor_type: 'Bottom',
                      value: 'NEXT_CURSOR_TOKEN',
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const page = parseTimelinePage(raw);
    expect(page.done).toBe(false);
    expect(page.bottomCursor).toBe('NEXT_CURSOR_TOKEN');
    expect(page.tweetResults).toEqual([{ rest_id: '101' }, { rest_id: '102' }]);
  });

  it('maps x-web tweet fields (details, counts, media_entities2, entities, quote, reply_to, repost)', () => {
    const rawTweet = {
      __typename: 'Tweet',
      rest_id: '2093051617721647434',
      core: {
        user_results: {
          result: {
            core: { name: 'Gregor Zunic', screen_name: 'gregpr07' },
            avatar: { image_url: 'https://pbs.twimg.com/profile_images/1/a.jpg' },
            verification: { is_blue_verified: true },
          },
        },
      },
      counts: {
        reply_count: 13,
        retweet_count: 80,
        quote_count: 2,
        favorite_count: 1610,
        bookmark_count: 1146,
      },
      views: { count: '154550' },
      details: {
        created_at_ms: 1787857367000,
        display_text_range: [0, 34],
        full_text: 'Hello @alice #ai $NVDA example.com https://t.co/vid123',
        hashtag_entities: [{ indices: [13, 16], text: 'ai' }],
        cashtag_entities: [{ indices: [17, 22], text: 'NVDA' }],
      },
      mention_entities: [{ indices: [6, 12], screen_name: 'alice' }],
      url_entities: [
        {
          indices: [23, 34],
          url: 'https://t.co/ex',
          expanded_url: 'https://example.com',
          display_url: 'example.com',
        },
      ],
      media_entities2: [
        {
          type: 'video',
          indices: [35, 54],
          media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/1/img/thumb.jpg',
          video_info: {
            variants: [
              { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/1/pl.m3u8' },
              { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/1/vid/avc1/948x720/a.mp4' },
              { bitrate: 10368000, content_type: 'video/mp4', url: 'https://video.twimg.com/1/vid/avc1/1424x1080/b.mp4' },
            ],
          },
        },
      ],
      quoted_tweet_results: {
        result: {
          rest_id: '2092999180780556643',
          core: {
            user_results: {
              result: {
                core: { name: 'Vercel', screen_name: 'vercel' },
                verification: { verified_type: 'Business' },
              },
            },
          },
          details: {
            created_at_ms: 1787844865000,
            full_text: 'We built vgpu.sh',
          },
        },
      },
      reply_to_results: { rest_id: '2093000000000000000' },
      reply_to_user_results: { result: { core: { screen_name: 'someone_else' } } },
    };

    expect(tweetCreatedAtMs(rawTweet)).toBe(1787857367000);
    expect(repliesToAnotherAuthor(rawTweet)).toBe(true);

    const node = jsonToTweetNode(rawTweet);
    expect(node.tweetId).toBe('2093051617721647434');
    expect(node.author).toEqual({
      name: 'Gregor Zunic',
      handle: 'gregpr07',
      avatarUrl: 'https://pbs.twimg.com/profile_images/1/a.jpg',
      verified: true,
    });
    expect(node.date).toBe(new Date(1787857367000).toISOString());
    expect(node.engagement).toEqual({
      replies: 13,
      reposts: 82,
      likes: 1610,
      bookmarks: 1146,
      views: 154550,
    });
    // Trailing media t.co link must be stripped via media_entities2.indices
    const md = renderMarkdown(jsonToAst(rawTweet));
    expect(md).not.toContain('t.co/vid123');
    expect(md).toContain('[example.com](https://example.com)');
    expect(node.text).toContainEqual({
      type: 'entity',
      kind: 'mention',
      value: 'alice',
      url: 'https://x.com/alice',
    });
    expect(node.text).toContainEqual({
      type: 'entity',
      kind: 'hashtag',
      value: 'ai',
      url: 'https://x.com/hashtag/ai',
    });
    expect(node.text).toContainEqual({
      type: 'entity',
      kind: 'cashtag',
      value: 'NVDA',
      url: 'https://x.com/search?q=%24NVDA',
    });
    expect(node.media).toEqual([
      {
        kind: 'video',
        url: 'https://video.twimg.com/1/vid/avc1/948x720/a.mp4',
        posterUrl: 'https://pbs.twimg.com/amplify_video_thumb/1/img/thumb.jpg',
      },
    ]);
    expect(node.quotedTweet?.author).toEqual({ name: 'Vercel', handle: 'vercel', verified: true });

    // Repost unwrapping via x-web `retweeted_tweet_results`
    const repostWrap = {
      rest_id: '999',
      retweeted_tweet_results: { result: rawTweet },
    };
    expect(repostOriginal(repostWrap)).toBe(rawTweet);
  });

  it('merges ArticleByTweetId snake_case content_state into x-web TweetDetail', () => {
    const tweetDetailRaw = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              __typename: 'TimelineAddEntries',
              entries: [
                {
                  entry_id: 'tweet-2076690611399176506',
                  content: {
                    __typename: 'TimelineTimelineItem',
                    content: {
                      tweet_results: {
                        result: {
                          rest_id: '2076690611399176506',
                          core: {
                            user_results: {
                              result: { core: { name: 'DeRonin', screen_name: 'DeRonin_' } },
                            },
                          },
                          counts: { favorite_count: 100, retweet_count: 10, reply_count: 5 },
                          details: { created_at_ms: 1783956599000, full_text: 'https://t.co/art' },
                          url_entities: [{ expanded_url: 'http://x.com/i/article/2076621229964836864' }],
                          article: {
                            article_results: {
                              result: {
                                rest_id: '2076621229964836864',
                                title: 'Course Title',
                                preview_text: 'Preview text only',
                                cover_media_results: {
                                  result: {
                                    media_info: { original_img_url: 'https://pbs.twimg.com/media/COVER.jpg' },
                                  },
                                },
                              },
                            },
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

    const articleByTweetIdRaw = {
      data: {
        tweet_result_by_rest_id: {
          rest_id: '2076690611399176506',
          result: {
            __typename: 'Tweet',
            article: {
              article_results: {
                result: {
                  title: 'Course Title',
                  cover_media_results: {
                    result: {
                      media_info: { original_img_url: 'https://pbs.twimg.com/media/COVER.jpg' },
                    },
                  },
                  content_state: {
                    blocks: [
                      {
                        type: 'unstyled',
                        text: 'Bold intro line',
                        inline_style_ranges: [{ offset: 0, length: 4, style: 'Bold' }],
                        entity_ranges: [],
                      },
                      {
                        type: 'atomic',
                        text: ' ',
                        inline_style_ranges: [],
                        entity_ranges: [{ offset: 0, length: 1, key: 0 }],
                      },
                      {
                        type: 'atomic',
                        text: ' ',
                        inline_style_ranges: [],
                        entity_ranges: [{ offset: 0, length: 1, key: 1 }],
                      },
                      {
                        type: 'atomic',
                        text: ' ',
                        inline_style_ranges: [],
                        entity_ranges: [{ offset: 0, length: 1, key: 2 }],
                      },
                    ],
                    entity_map: [
                      {
                        key: '0',
                        value: {
                          type: 'MEDIA',
                          data: { media_items: [{ media_id: 'm1' }] },
                        },
                      },
                      {
                        key: '1',
                        value: {
                          type: 'TWEET',
                          data: { tweet_id: '2071293386724982947' },
                        },
                      },
                      {
                        key: '2',
                        value: {
                          type: 'MARKDOWN',
                          data: { markdown: '```ts\nconst ok = true;\n```' },
                        },
                      },
                    ],
                  },
                  media_entities: [
                    {
                      media_id: 'm1',
                      media_info: { original_img_url: 'https://pbs.twimg.com/media/IMG1.png' },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    };

    expect(flattenTweetDetail(tweetDetailRaw)).toHaveLength(1);
    expect(tweetDetailNeedsArticleBody(tweetDetailRaw, '2076690611399176506')).toBe(true);

    const articleOverride = extractArticlePayload(articleByTweetIdRaw);
    expect(articleOverride).not.toBeNull();
    expect(tweetDetailEmbeddedTweetIds(tweetDetailRaw, '2076690611399176506', articleOverride)).toEqual([
      '2071293386724982947',
    ]);
    expect(articleEmbeddedTweetIds({ article: articleOverride })).toEqual(['2071293386724982947']);

    const doc = tweetDetailToDocument(tweetDetailRaw, '2076690611399176506', undefined, undefined, articleOverride);
    expect(doc.metadata.type).toBe('article');
    expect(doc.metadata.title).toBe('Course Title');
    expect(doc.metadata.engagement).toEqual({ replies: 5, reposts: 10, likes: 100 });
    const body = doc.body as ArticleNode;
    expect(body.banner?.url).toBe('https://pbs.twimg.com/media/COVER?format=jpg&name=large');
    const md = renderMarkdown(doc);
    expect(md).toContain('**Bold** intro line');
    expect(md).toContain('https://pbs.twimg.com/media/IMG1?format=png&name=large');
    expect(md).toContain('```ts\nconst ok = true;\n```');
    expect(md).toContain('https://x.com/i/status/2071293386724982947');
  });

  it('uses Grok auto-translation only for requested translatedIds (#206)', () => {
    const rawTweet = {
      rest_id: '2092275926575055212',
      core: { user_results: { result: { core: { name: 'Aydin', screen_name: 'aydin' } } } },
      details: { created_at_ms: 1787660000000, full_text: 'متن کوتاه' },
      note_tweet: {
        note_tweet_results: {
          result: { text: 'متن بلند فارسی کامل درباره هوش مصنوعی' },
        },
      },
      grok_translated_post_with_availability: {
        is_available: true,
        data: {
          translation: 'Full English translation about #AI',
          entities: { hashtags: [{ indices: [31, 34], text: 'AI' }] },
        },
      },
      quoted_tweet_results: {
        result: {
          rest_id: '2092477035826540646',
          core: { user_results: { result: { core: { name: 'Bob', screen_name: 'bob' } } } },
          details: { created_at_ms: 1787650000000, full_text: 'متن نقل قول' },
          grok_translated_post_with_availability: {
            is_available: true,
            data: { translation: 'Translated quoted post' },
          },
        },
      },
    };

    // Default (no translatedIds) keeps original text for both outer and quoted.
    const original = jsonToTweetNode(rawTweet);
    expect(original.text).toEqual([{ type: 'text', value: 'متن بلند فارسی کامل درباره هوش مصنوعی' }]);
    expect(original.quotedTweet?.text).toEqual([{ type: 'text', value: 'متن نقل قول' }]);

    // Requesting translation only for the outer post leaves the quoted post original.
    const outerOnly = jsonToTweetNode(rawTweet, {
      translatedIds: new Set(['2092275926575055212']),
    });
    expect(outerOnly.text).toEqual([
      { type: 'text', value: 'Full English translation about ' },
      { type: 'entity', kind: 'hashtag', value: 'AI', url: 'https://x.com/hashtag/AI' },
    ]);
    expect(outerOnly.quotedTweet?.text).toEqual([{ type: 'text', value: 'متن نقل قول' }]);

    // Requesting both translates both.
    const both = jsonToTweetNode(rawTweet, {
      translatedIds: new Set(['2092275926575055212', '2092477035826540646']),
    });
    expect(both.quotedTweet?.text).toEqual([{ type: 'text', value: 'Translated quoted post' }]);

    // When Grok marks is_available: false, falls back cleanly to original note_tweet.
    const unavailable = jsonToTweetNode(
      { ...rawTweet, grok_translated_post_with_availability: { is_available: false } },
      { translatedIds: new Set(['2092275926575055212']) }
    );
    expect(unavailable.text).toEqual([{ type: 'text', value: 'متن بلند فارسی کامل درباره هوش مصنوعی' }]);
  });
});

describe('x-web GraphQL payloads (captured SSR Relay JSON)', () => {
  const xwebDir = resolve(__dirname, 'fixtures/xweb');

  it('maps real gregpr07 quote+video TweetDetail Relay payload', () => {
    const htmlPath = resolve(xwebDir, 'xweb-quote-video-gregpr07.html');
    if (!existsSync(htmlPath)) return;
    const payloads = extractRelayPayloads(htmlPath);
    const conv = payloads.find(
      (p) => !!(p as { data?: { threaded_conversation_with_injections_v2?: unknown } }).data?.threaded_conversation_with_injections_v2
    );
    expect(conv).toBeDefined();

    const doc = tweetDetailToDocument(conv, '2093051617721647434');
    expect(doc.metadata.type).toBe('tweet');
    expect(doc.metadata.author.handle).toBe('gregpr07');
    const body = doc.body as TweetNode;
    expect(body.media[0]?.kind).toBe('video');
    expect(body.media[0]?.url).toContain('.mp4');
    expect(body.quotedTweet?.author.handle).toBe('vercel');
    expect(body.quotedTweet?.media[0]?.kind).toBe('video');
  });

  it('maps real neural_avb quote+article-card TweetDetail Relay payload', () => {
    const htmlPath = resolve(xwebDir, 'xweb-quote-article-neural_avb.html');
    if (!existsSync(htmlPath)) return;
    const payloads = extractRelayPayloads(htmlPath);
    const conv = payloads.find(
      (p) => !!(p as { data?: { threaded_conversation_with_injections_v2?: unknown } }).data?.threaded_conversation_with_injections_v2
    );
    expect(conv).toBeDefined();

    const doc = tweetDetailToDocument(conv, '2061918166566195329');
    expect(doc.metadata.author.handle).toBe('neural_avb');
    const body = doc.body as TweetNode;
    expect(body.media[0]?.kind).toBe('image');
    expect(body.quotedTweet?.author.handle).toBe('trq212');
    expect(body.quotedTweet?.articleCard?.title).toContain('harness for every task');
  });

  it('maps real DeRonin_ TweetDetail + ArticleByTweetId Relay payloads', () => {
    const htmlPath = resolve(xwebDir, 'xweb-article-ssr-deronin.html');
    if (!existsSync(htmlPath)) return;
    const payloads = extractRelayPayloads(htmlPath);
    const conv = payloads.find(
      (p) => !!(p as { data?: { threaded_conversation_with_injections_v2?: unknown } }).data?.threaded_conversation_with_injections_v2
    );
    const artResp = payloads.find((p) => {
      const a = extractArticlePayload(p) as { article_results?: { result?: { content_state?: unknown } } } | null;
      return !!a?.article_results?.result?.content_state;
    });
    expect(conv).toBeDefined();
    expect(artResp).toBeDefined();
    expect(tweetDetailNeedsArticleBody(conv, '2076690611399176506')).toBe(true);

    const override = extractArticlePayload(artResp);
    const embeddedIds = tweetDetailEmbeddedTweetIds(conv, '2076690611399176506', override);
    expect(embeddedIds).toContain('2071293386724982947');

    const doc = tweetDetailToDocument(conv, '2076690611399176506', undefined, undefined, override);
    expect(doc.metadata.type).toBe('article');
    expect(doc.metadata.title).toBe('Start a 1-Person Business with Claude (FULL COURSE)');
    const body = doc.body as ArticleNode;
    expect(body.banner?.url).toContain('HNHjD_3WYAEV_6h');
    expect(body.children.length).toBeGreaterThan(20);
    const md = renderMarkdown(doc);
    expect(md).toContain('I run a **$40k MRR agency with zero employees**');
    expect(md).toContain('```plaintext');
  });

  it('resolves full Grok translation from captured auto-translated TweetDetail (#206)', () => {
    const jsonPath = resolve(__dirname, '_local/tweet-detail-translated.json');
    if (!existsSync(jsonPath)) return;
    const raw = JSON.parse(readFileSync(jsonPath, 'utf-8'));
    const results = flattenTweetDetail(raw);
    const longPost = results.find(
      (r) => (r as { rest_id?: string }).rest_id === '2092275926575055212'
    );
    expect(longPost).toBeDefined();

    const untranslated = jsonToTweetNode(longPost);
    expect(renderMarkdown({ version: 1, metadata: { type: 'tweet', sourceUrl: '', tweetId: '2092275926575055212', author: untranslated.author, date: '' }, body: untranslated })).toContain('معرفی: حیطه کارهای من با AI');

    const translated = jsonToTweetNode(longPost, {
      translatedIds: new Set(['2092275926575055212']),
    });
    const translatedMd = renderMarkdown({
      version: 1,
      metadata: { type: 'tweet', sourceUrl: '', tweetId: '2092275926575055212', author: translated.author, date: '' },
      body: translated,
    });
    expect(translatedMd).toContain('1) Introduction: The Scope of My Work with AI');
    expect(translatedMd).toContain('(With direct API to OpenAI)');
  });
});
