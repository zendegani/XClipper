import { describe, expect, it, vi } from 'vitest';
import { resolveVideoUrls } from '../src/background/resolve-video';

function videoTweetDetail(tweetId: string, posterUrl: string, mp4Url: string) {
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            type: 'TimelineAddEntries',
            entries: [
              {
                entryId: `tweet-${tweetId}`,
                content: {
                  entryType: 'TimelineTimelineItem',
                  itemContent: {
                    itemType: 'TimelineTweet',
                    tweet_results: {
                      result: {
                        rest_id: tweetId,
                        core: { user_results: { result: { legacy: { name: 'Bob', screen_name: 'bob' } } } },
                        legacy: {
                          id_str: tweetId,
                          created_at: 'Wed Oct 10 20:19:24 +0000 2018',
                          full_text: 'watch this',
                          extended_entities: {
                            media: [
                              {
                                type: 'video',
                                media_url_https: posterUrl,
                                video_info: {
                                  variants: [
                                    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/v.m3u8' },
                                    { bitrate: 832000, content_type: 'video/mp4', url: mp4Url },
                                  ],
                                },
                              },
                            ],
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
}

describe('resolveVideoUrls', () => {
  it('returns an empty map without calling the client for non-numeric tweet ids', async () => {
    const fetchTweetDetail = vi.fn(async () => null);
    const map = await resolveVideoUrls('not-a-number', { fetchTweetDetail });
    expect(map.size).toBe(0);
    expect(fetchTweetDetail).not.toHaveBeenCalled();
  });

  it('returns an empty map when the client has no access or template (null)', async () => {
    const fetchTweetDetail = vi.fn(async () => null);
    const map = await resolveVideoUrls('12345', { fetchTweetDetail });
    expect(map.size).toBe(0);
    expect(fetchTweetDetail).toHaveBeenCalledWith('12345', { retry: false });
  });

  it('maps poster keys to MP4 URLs from the TweetDetail payload', async () => {
    const poster = 'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/abc.jpg';
    const mp4 = 'https://video.twimg.com/ext_tw_video/123/pu/vid/720/abc.mp4';
    const fetchTweetDetail = vi.fn(async () => videoTweetDetail('12345', poster, mp4));

    const map = await resolveVideoUrls('12345', { fetchTweetDetail });
    expect(map.get('/ext_tw_video_thumb/123/pu/img/abc')).toBe(mp4);
    expect(fetchTweetDetail).toHaveBeenCalledWith('12345', { retry: false });
  });

  it('returns an empty map on client error instead of throwing', async () => {
    const fetchTweetDetail = vi.fn(async () => {
      throw new Error('network failed');
    });
    const map = await resolveVideoUrls('12345', { fetchTweetDetail });
    expect(map.size).toBe(0);
  });
});
