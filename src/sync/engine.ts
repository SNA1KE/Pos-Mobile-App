import type { Database } from '@nozbe/watermelondb';

import { readCursor, setSetting, SETTING_KEYS } from '../db/settings';

import { applyCatalogPage, applyEventsPage, applyInventorySnapshot } from './apply';
import { fetchCatalogPage, fetchEventsPage, fetchInventorySnapshot, type FetchLike } from './api';
import { CatalogProtocolError } from './types';

/**
 * Pulls the catalog until the server reports no more pages.
 *
 * Each page is committed atomically by `applyCatalogPage`, so an interrupted sync
 * (network loss, app kill) leaves the cursor at the last fully applied page. The next
 * run resumes from that cursor; nothing is skipped and re-delivered events are
 * deduplicated by the local ledger.
 */
export interface SyncCatalogOptions {
  db: Database;
  baseUrl: string;
  token: string;
  fetchImpl?: FetchLike;
  /** Events requested per HTTP page (server max is 500). */
  pageSize?: number;
  /** Safety stop for a server that never reports hasMore=false. */
  maxPages?: number;
  onPage?: (progress: { pages: number; applied: number; cursor: string }) => void;
}

export interface SyncCatalogResult {
  applied: number;
  skipped: number;
  pages: number;
  cursor: string;
  storeId: string;
}

export class SyncPageLimitError extends Error {
  constructor(message = 'Sync did not finish; more pages remain and will be retried.') {
    super(message);
    this.name = 'SyncPageLimitError';
  }
}

export async function syncCatalog(options: SyncCatalogOptions): Promise<SyncCatalogResult> {
  const pageSize = options.pageSize ?? 200;
  const maxPages = options.maxPages ?? 1000;

  let cursor = await readCursor(options.db);
  let applied = 0;
  let skipped = 0;
  let pages = 0;
  let storeId = '';
  let hasMore = false;

  while (pages < maxPages) {
    const page = await fetchCatalogPage({
      baseUrl: options.baseUrl,
      token: options.token,
      cursor,
      limit: pageSize,
      fetchImpl: options.fetchImpl,
    });

    const before = cursor;
    const result = await applyCatalogPage(options.db, page);
    applied += result.applied;
    skipped += result.skipped;
    cursor = result.cursor;
    storeId = page.storeId;
    pages += 1;
    hasMore = page.hasMore;
    options.onPage?.({ pages, applied, cursor });

    if (!hasMore) {
      break;
    }
    if (BigInt(cursor) <= BigInt(before)) {
      // hasMore=true with no forward cursor would loop forever; treat it as a
      // protocol error instead of silently hanging the terminal.
      throw new CatalogProtocolError('Sync page did not advance the cursor');
    }
  }

  if (hasMore) {
    throw new SyncPageLimitError();
  }

  await setSetting(options.db, SETTING_KEYS.lastSyncedAt, String(Date.now()));

  return { applied, skipped, pages, cursor, storeId };
}

/**
 * Fetches and applies the initial inventory snapshot for a store.
 * Does NOT advance the global event cursor.
 */
export interface SyncInventorySnapshotOptions {
  db: Database;
  baseUrl: string;
  token: string;
  storeId: string;
  fetchImpl?: FetchLike;
}

export async function syncInventorySnapshot(
  options: SyncInventorySnapshotOptions,
): Promise<{ applied: number; watermark: string }> {
  const snapshot = await fetchInventorySnapshot({
    baseUrl: options.baseUrl,
    token: options.token,
    fetchImpl: options.fetchImpl,
  });
  if (snapshot.storeId !== options.storeId) {
    throw new CatalogProtocolError('Snapshot store does not match expected store.');
  }
  const result = await applyInventorySnapshot(options.db, options.storeId, snapshot);
  return result;
}

/**
 * Unified event pull (E2E-23B/C). Pulls ALL outbox events (product, inventory,
 * sale, ...) through /api/sync/events using the same per-tenant cursor.
 */
export interface SyncEventsOptions {
  db: Database;
  baseUrl: string;
  token: string;
  fetchImpl?: FetchLike;
  pageSize?: number;
  maxPages?: number;
  onPage?: (progress: { pages: number; applied: number; cursor: string }) => void;
}

export async function syncEvents(options: SyncEventsOptions): Promise<SyncCatalogResult> {
  const pageSize = options.pageSize ?? 200;
  const maxPages = options.maxPages ?? 1000;

  let cursor = await readCursor(options.db);
  let applied = 0;
  let skipped = 0;
  let pages = 0;
  let storeId = '';
  let hasMore = false;

  while (pages < maxPages) {
    const page = await fetchEventsPage({
      baseUrl: options.baseUrl,
      token: options.token,
      cursor,
      limit: pageSize,
      fetchImpl: options.fetchImpl,
    });

    const before = cursor;
    const result = await applyEventsPage(options.db, page);
    applied += result.applied;
    skipped += result.skipped;
    cursor = result.cursor;
    storeId = page.storeId;
    pages += 1;
    hasMore = page.hasMore;
    options.onPage?.({ pages, applied, cursor });

    if (!hasMore) {
      break;
    }
    if (BigInt(cursor) <= BigInt(before)) {
      throw new CatalogProtocolError('Sync page did not advance the cursor');
    }
  }

  if (hasMore) {
    throw new SyncPageLimitError();
  }

  await setSetting(options.db, SETTING_KEYS.lastSyncedAt, String(Date.now()));

  return { applied, skipped, pages, cursor, storeId };
}
