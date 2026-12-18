import { syncIndexes, indexDefinitionMatches } from '../../src/models/validation.js';
import { activityLogIndexes, ACTIVITY_RETENTION_DAYS } from '../../src/models/activityLog.js';

// A stand-in for a live collection that already has indexes — the fake DB used elsewhere
// doesn't model index options, and this is exactly the production upgrade path.
function collectionWith(existing) {
  const calls = [];
  return {
    calls,
    indexes: async () => existing,
    dropIndex: async (name) => calls.push(['drop', name]),
    createIndexes: async (defs) => calls.push(['create', defs.map((d) => d.name)]),
  };
}

describe('activity log 30-day retention', () => {
  it('expires entries after 30 days', () => {
    expect(ACTIVITY_RETENTION_DAYS).toBe(30);
    expect(activityLogIndexes[0]).toMatchObject({ key: { createdAt: -1 }, expireAfterSeconds: 30 * 24 * 60 * 60 });
  });

  it('upgrades an existing plain createdAt index into the TTL index (drop + recreate)', async () => {
    const live = collectionWith([{ name: 'idx_created', key: { createdAt: -1 } }]);
    await syncIndexes(live, activityLogIndexes);
    expect(live.calls).toEqual([['drop', 'idx_created'], ['create', ['idx_created']]]);
  });

  it('leaves the TTL index alone once it is already in place', async () => {
    const live = collectionWith([{ name: 'idx_created', key: { createdAt: -1 }, expireAfterSeconds: 2592000 }]);
    await syncIndexes(live, activityLogIndexes);
    expect(live.calls).toEqual([['create', ['idx_created']]]);
  });

  it('treats a changed expiry as a different index', () => {
    expect(indexDefinitionMatches({ key: { a: 1 }, expireAfterSeconds: 10 }, { key: { a: 1 }, expireAfterSeconds: 20 })).toBe(false);
    expect(indexDefinitionMatches({ key: { a: 1 } }, { key: { a: 1 } })).toBe(true);
  });
});
