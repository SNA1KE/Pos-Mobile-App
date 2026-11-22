import { Q } from '@nozbe/watermelondb';
import type { Database } from '@nozbe/watermelondb';

import type { AppSetting } from '../db/models';
import { SETTING_KEYS, setSetting } from '../db/settings';

import { fetchCheckoutConfig, type SaleFetchLike } from './api';
import { parseStoredCheckoutConfig, SaleProtocolError, type CheckoutConfig } from './types';

/** Reads the last validated checkout snapshot. Missing/corrupt data means "not ready". */
export async function loadCheckoutConfig(db: Database): Promise<CheckoutConfig | null> {
  const rows = await db
    .get<AppSetting>('app_settings')
    .query(Q.where('setting_key', SETTING_KEYS.checkoutConfig))
    .fetch();
  const raw = rows[0]?.value;
  return raw ? parseStoredCheckoutConfig(raw) : null;
}

export async function saveCheckoutConfig(
  db: Database,
  config: CheckoutConfig,
): Promise<void> {
  await setSetting(db, SETTING_KEYS.checkoutConfig, JSON.stringify(config));
}

export interface SyncCheckoutConfigOptions {
  db: Database;
  baseUrl: string;
  token: string;
  /** The enrolled store; a response for another store must never replace the cache. */
  expectedStoreId?: string;
  fetchImpl?: SaleFetchLike;
}

/**
 * Refreshes store currency/tax settings and the active employee list.
 *
 * The freshly fetched snapshot replaces the cached one only after the whole response
 * validates. If the network fails, the previous snapshot remains usable and the UI
 * shows its age; it is never silently replaced with guessed defaults.
 */
export async function syncCheckoutConfig(
  options: SyncCheckoutConfigOptions,
): Promise<CheckoutConfig> {
  const remote = await fetchCheckoutConfig({
    baseUrl: options.baseUrl,
    token: options.token,
    fetchImpl: options.fetchImpl,
  });
  if (remote.settings && remote.settings.storeId !== remote.storeId) {
    throw new SaleProtocolError('Checkout settings do not belong to the returned store.');
  }
  if (options.expectedStoreId && remote.storeId !== options.expectedStoreId) {
    throw new SaleProtocolError('The server returned checkout settings for a different store.');
  }
  const seen = new Set<string>();
  for (const employee of remote.employees) {
    if (seen.has(employee.id)) {
      throw new SaleProtocolError('Checkout config contains duplicate employees.');
    }
    seen.add(employee.id);
  }
  const config: CheckoutConfig = { ...remote, fetchedAt: Date.now() };
  await saveCheckoutConfig(options.db, config);
  return config;
}
