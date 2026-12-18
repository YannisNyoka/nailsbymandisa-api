import { runScheduledJobs } from '../../src/jobs/scheduler.js';

describe('runScheduledJobs', () => {
  it('runs jobs in order and keeps going when one fails', async () => {
    const calls = [];
    const jobs = [
      { name: 'a', run: async () => { calls.push('a'); return 1; } },
      { name: 'b', run: async () => { calls.push('b'); throw new Error('Yoco down'); } },
      { name: 'c', run: async () => { calls.push('c'); return 3; } },
    ];
    const results = await runScheduledJobs({ jobs });
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(results).toEqual({
      a: { ok: true, result: 1 },
      b: { ok: false, error: 'Yoco down' },
      c: { ok: true, result: 3 },
    });
  });

  it('skips a pass while the previous one is still running', async () => {
    let release;
    const slow = [{ name: 'slow', run: () => new Promise((r) => { release = r; }) }];
    const first = runScheduledJobs({ jobs: slow });
    const second = await runScheduledJobs({ jobs: slow });
    expect(second).toEqual({ skipped: true });
    release('done');
    expect(await first).toEqual({ slow: { ok: true, result: 'done' } });
  });
});
