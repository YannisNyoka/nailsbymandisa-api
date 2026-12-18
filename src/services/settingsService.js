import { getSettings as getSettingsDoc, settingsCollection, SETTINGS_DOC_ID } from '../models/settings.js';
import { getDb } from '../config/db.js';

// The single settings document is read on almost every request that does real work
// (booking quotes, slot checks, checkout, emails, loyalty, the public site) but changes
// rarely — and with the API and database in different regions every read costs a full
// network round trip. So it's cached in memory here:
//  - cleared immediately by updateSettings() below, the only code path that writes it, so
//    an admin's change is visible on their very next request;
//  - also expires after CACHE_TTL_MS, as a backstop should the document ever be edited
//    outside the app (e.g. directly in Atlas) or by a second API instance;
//  - tied to the current database handle, so swapping databases (tests use a fresh fake DB
//    per test) can never serve another database's settings.
// Callers each get their own copy, so one caller mutating its settings object can't leak
// into anyone else's.
const CACHE_TTL_MS = 60_000;
let cache = null; // { db, value, expiresAt }

export async function getSettings() {
  const db = getDb();
  if (cache && cache.db === db && cache.expiresAt > Date.now()) return structuredClone(cache.value);
  const value = await getSettingsDoc();
  cache = { db, value, expiresAt: Date.now() + CACHE_TTL_MS };
  return structuredClone(value);
}

export function clearSettingsCache() {
  cache = null;
}

// Partial update — merges provided fields into the single settings document. §2 requires
// these to be admin-editable without a code change, so every field booking/loyalty/etc.
// logic reads (deposit amount, cancellation window, hours, ...) must come from here, never
// be hardcoded in a service.
export async function updateSettings(partial) {
  await getSettingsDoc(); // ensures the doc exists before updating
  await settingsCollection().updateOne(
    { _id: SETTINGS_DOC_ID },
    { $set: { ...partial, updatedAt: new Date() } }
  );
  clearSettingsCache();
  return getSettings();
}
