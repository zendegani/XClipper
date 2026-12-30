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
    expect(fetchTweetDetail).toHaveBeenCalledWith('12345');
  });

  it('maps poster keys to MP4 URLs from the TweetDetail payload', async () => {
    const poster = 'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/abc.jpg';
    const mp4 = 'https://video.twimg.com/ext_tw_video/123/pu/vid/720/abc.mp4';
    const fetchTweetDetail = vi.fn(async () => videoTweetDetail('12345', poster, mp4));

    const map = await resolveVideoUrls('12345', { fetchTweetDetail });
    expect(map.get('/ext_tw_video_thumb/123/pu/img/abc')).toBe(mp4);
    expect(fetchTweetDetail).toHaveBeenCalledWith('12345');
  });

  it('returns an empty map on client error instead of throwing', async () => {
    const fetchTweetDetail = vi.fn(async () => {
      throw new Error('network failed');
    });
    const map = await resolveVideoUrls('12345', { fetchTweetDetail });
    expect(map.size).toBe(0);
  });

  it('maps poster keys to MP4 URLs from reply-context posts as well as the reply', async () => {
    const parentPoster = 'https://pbs.twimg.com/ext_tw_video_thumb/111/pu/img/parent.jpg';
    const parentMp4 = 'https://video.twimg.com/ext_tw_video/111/pu/vid/720/parent.mp4';
    const replyPoster = 'https://pbs.twimg.com/ext_tw_video_thumb/222/pu/img/reply.jpg';
    const replyMp4 = 'https://video.twimg.com/ext_tw_video/222/pu/vid/720/reply.mp4';
    const parentEntry = videoTweetDetail('111', parentPoster, parentMp4).data.threaded_conversation_with_injections_v2
      .instructions[0].entries[0];
    const replyEntry = videoTweetDetail('222', replyPoster, replyMp4).data.threaded_conversation_with_injections_v2
      .instructions[0].entries[0];
    replyEntry.content.itemContent.tweet_results.result.core.user_results.result.legacy = {
      name: 'Alice',
      screen_name: 'alice',
    };
    const raw = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [{ type: 'TimelineAddEntries', entries: [parentEntry, replyEntry] }],
        },
      },
    };
    const fetchTweetDetail = vi.fn(async () => raw);

    const map = await resolveVideoUrls('222', { fetchTweetDetail });
    expect(map.get('/ext_tw_video_thumb/111/pu/img/parent')).toBe(parentMp4);
    expect(map.get('/ext_tw_video_thumb/222/pu/img/reply')).toBe(replyMp4);
  });
});
