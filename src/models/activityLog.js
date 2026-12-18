import { getDb } from '../config/db.js';

export const COLLECTION = 'activityLog';

// Internal admin activity feed (§4.12) — distinct from clientNotifications.js, which is
// the customer-facing notification center. Named activityLog (not "notifications", the
// name used in the project brief's data model list) specifically to avoid colliding with
// the already-built customer-facing /api/notifications route.
export const activityLogJsonSchema = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['type', 'message', 'createdAt'],
    properties: {
      type: { bsonType: 'string' },
      message: { bsonType: 'string' },
      actorUserId: { bsonType: ['objectId', 'null'] },
      metadata: { bsonType: ['object', 'null'] },
      createdAt: { bsonType: 'date' },
    },
  },
};

// How long activity entries are kept. Older ones are deleted automatically by MongoDB
// itself (a TTL index — its background monitor runs about once a minute), not by app
// code, so no scheduled job is needed and nothing has to be awake for it to happen. The
// feed is a recent-activity view; nothing in the app reads entries this old.
export const ACTIVITY_RETENTION_DAYS = 30;

export const activityLogIndexes = [
  {
    key: { createdAt: -1 },
    name: 'idx_created',
    expireAfterSeconds: ACTIVITY_RETENTION_DAYS * 24 * 60 * 60,
  },
];

export function activityLogCollection() {
  return getDb().collection(COLLECTION);
}
