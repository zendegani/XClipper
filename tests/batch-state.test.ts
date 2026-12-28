import { describe, it, expect } from 'vitest';
import {
  SCROLL_BATCH_MAX_ITEMS,
  appendUrls,
  cancelJob,
  createJob,
  currentUrl,
  pauseJob,
  recordResult,
  resumeJob,
  type ScrollBatchJob,
} from '../src/background/batch-state';
import { planBatch } from '../src/background/batch-sink';
import { DEFAULT_SETTINGS } from '../src/shared/settings';

const NOW = new Date(2026, 5, 11, 14, 30, 52);
const PLAN = planBatch(DEFAULT_SETTINGS, 'md', 'separate');

describe('createJob', () => {
  it('normalizes, dedupes, and records invalid URLs as failures', () => {
    const job = createJob(
      [
        'https://x.com/a/status/1',
        'https://x.com/a/status/1/photo/1', // dupe of the first after normalization
        'https://x.com/b/status/2',
        'https://x.com/not-a-status',
      ],
      NOW,
      PLAN
    );
    expect(job.urls).toEqual(['https://x.com/a/status/1', 'https://x.com/b/status/2']);
    expect(job.failures).toEqual([
      { url: 'https://x.com/not-a-status', error: 'Not an x.com status URL' },
    ]);
    expect(job.status).toBe('running');
    expect(job.nextIndex).toBe(0);
  });

  it('caps the queue at SCROLL_BATCH_MAX_ITEMS', () => {
    const urls = Array.from(
      { length: SCROLL_BATCH_MAX_ITEMS + 50 },
      (_, i) => `https://x.com/u/status/${i + 1}`
    );
    const job = createJob(urls, NOW, PLAN);
    expect(job.urls).toHaveLength(SCROLL_BATCH_MAX_ITEMS);
  });

  it('derives the folder name from the start time and optional download folder', () => {
    expect(createJob([], NOW, PLAN).folder).toBe('xclipper-batch-20260611-143052');
    expect(createJob([], NOW, PLAN, 'XClipper').folder).toBe('XClipper/xclipper-batch-20260611-143052');
  });
});

describe('recordResult', () => {
  const twoItemJob = (): ScrollBatchJob =>
    createJob(['https://x.com/a/status/1', 'https://x.com/b/status/2'], NOW, PLAN);

  it('advances on success', () => {
    const job = recordResult(twoItemJob(), { success: true });
    expect(job.completed).toBe(1);
    expect(job.nextIndex).toBe(1);
    expect(job.status).toBe('running');
    expect(currentUrl(job)).toBe('https://x.com/b/status/2');
  });

  it('records failures against the current URL and continues', () => {
    const job = recordResult(twoItemJob(), { success: false, error: 'Timed out' });
    expect(job.failures).toEqual([{ url: 'https://x.com/a/status/1', error: 'Timed out' }]);
    expect(job.completed).toBe(0);
    expect(job.nextIndex).toBe(1);
    expect(job.status).toBe('running');
  });

  it('marks the job done after the last item and clears timers', () => {
    const first = recordResult(twoItemJob(), { success: true });
    const second = recordResult(first, { success: true });
    expect(second.status).toBe('done');
    expect(second.deadline).toBeUndefined();
    expect(second.nextDispatchAt).toBeUndefined();
    expect(currentUrl(second)).toBeUndefined();
  });

  it('is a no-op on a non-running job', () => {
    const cancelled = cancelJob(twoItemJob());
    const job = recordResult(cancelled, { success: true });
    expect(job).toBe(cancelled);
  });

  it('counts consecutive failures and resets the run on success', () => {
    const job = createJob(
      ['https://x.com/a/status/1', 'https://x.com/b/status/2', 'https://x.com/c/status/3'],
      NOW,
      PLAN
    );
    const f1 = recordResult(job, { success: false, error: 'Timed out' });
    expect(f1.consecutiveFailures).toBe(1);
    const f2 = recordResult(f1, { success: false, error: 'Timed out' });
    expect(f2.consecutiveFailures).toBe(2);
    const ok = recordResult(f2, { success: true });
    expect(ok.consecutiveFailures).toBe(0);
  });
});

describe('cancelJob', () => {
  it('stops the job and clears timers', () => {
    const job = cancelJob({
      ...createJob(['https://x.com/a/status/1'], NOW, PLAN),
      awaitingResult: true,
      deadline: 123,
      nextDispatchAt: 456,
    });
    expect(job.status).toBe('cancelled');
    expect(job.awaitingResult).toBe(false);
    expect(job.deadline).toBeUndefined();
    expect(job.nextDispatchAt).toBeUndefined();
  });
});

describe('pauseJob / resumeJob', () => {
  it('pauses a running job, clearing the in-flight item state', () => {
    const job = pauseJob({
      ...createJob(['https://x.com/a/status/1'], NOW, PLAN),
      awaitingResult: true,
      deadline: 123,
      nextDispatchAt: 456,
    });
    expect(job.status).toBe('paused');
    expect(job.awaitingResult).toBe(false);
    expect(job.deadline).toBeUndefined();
    expect(job.nextDispatchAt).toBeUndefined();
  });

  it('resumes a paused job at the same item', () => {
    const paused = pauseJob(createJob(['https://x.com/a/status/1'], NOW, PLAN));
    const resumed = resumeJob(paused);
    expect(resumed.status).toBe('running');
    expect(resumed.nextIndex).toBe(0);
    expect(currentUrl(resumed)).toBe('https://x.com/a/status/1');
  });

  it('clears the auto-pause reason and failure run on resume', () => {
    const paused = {
      ...pauseJob(createJob(['https://x.com/a/status/1'], NOW, PLAN)),
      pauseReason: 'X is rate-limiting',
      consecutiveFailures: 5,
    };
    const resumed = resumeJob(paused);
    expect(resumed.pauseReason).toBeUndefined();
    expect(resumed.consecutiveFailures).toBe(0);
  });

  it('does not pause/resume jobs in other states', () => {
    const done = cancelJob(createJob(['https://x.com/a/status/1'], NOW, PLAN));
    expect(pauseJob(done)).toBe(done);
    expect(resumeJob(done)).toBe(done);
    const running = createJob(['https://x.com/a/status/1'], NOW, PLAN);
    expect(resumeJob(running)).toBe(running);
  });
});

describe('appendUrls', () => {
  const u = (id: string) => `https://x.com/user/status/${id}`;

  it('appends new normalized items not already queued', () => {
    const job = createJob([u('1'), u('2')], NOW, PLAN);
    const { job: next, added } = appendUrls(job, [u('3'), u('4')], new Set());
    expect(added).toBe(2);
    expect(next.urls).toEqual([u('1'), u('2'), u('3'), u('4')]);
  });

  it('skips items already in the queue (by status id) and exported ids', () => {
    const job = createJob([u('1'), u('2')], NOW, PLAN);
    const { job: next, added } = appendUrls(
      job,
      [u('2'), u('3'), u('4')],
      new Set(['4'])
    );
    expect(added).toBe(1); // 2 already queued, 4 already exported
    expect(next.urls).toEqual([u('1'), u('2'), u('3')]);
  });

  it('skips non-status urls and dedupes within the additions', () => {
    const job = createJob([u('1')], NOW, PLAN);
    const { job: next, added } = appendUrls(
      job,
      ['not a url', u('2'), u('2')],
      new Set()
    );
    expect(added).toBe(1);
    expect(next.urls).toEqual([u('1'), u('2')]);
  });

  it('returns the job unchanged when nothing is new', () => {
    const job = createJob([u('1')], NOW, PLAN);
    const result = appendUrls(job, [u('1')], new Set());
    expect(result.added).toBe(0);
    expect(result.job).toBe(job);
  });

  it('respects the hard item cap', () => {
    const many = Array.from({ length: SCROLL_BATCH_MAX_ITEMS }, (_, i) => u(`${i}`));
    const job = createJob(many, NOW, PLAN);
    const result = appendUrls(job, [u('9001'), u('9002')], new Set());
    expect(result.added).toBe(0);
    expect(result.job.urls).toHaveLength(SCROLL_BATCH_MAX_ITEMS);
  });

  it('is a no-op once the job is no longer running or paused', () => {
    const done = cancelJob(createJob([u('1')], NOW, PLAN));
    const result = appendUrls(done, [u('2')], new Set());
    expect(result.added).toBe(0);
    expect(result.job).toBe(done);
  });
});
