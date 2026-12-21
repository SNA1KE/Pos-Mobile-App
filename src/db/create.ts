import { Database } from '@nozbe/watermelondb';
import type { DatabaseAdapter } from '@nozbe/watermelondb/adapters/type';

import { AppSetting, InventoryBalance, LocalSale, LocalSaleLine, LocalSaleTender, Product, RemoteSale, RemoteSaleLine, RemoteSaleTender, StoreShift, SyncEvent, Variant } from './models';

export const modelClasses = [
  Product,
  Variant,
  SyncEvent,
  AppSetting,
  LocalSale,
  LocalSaleLine,
  LocalSaleTender,
  RemoteSale,
  RemoteSaleLine,
  RemoteSaleTender,
  InventoryBalance,
  StoreShift,
];

/**
 * Adapter-agnostic Database factory. Kept separate from the production SQLite import so
 * Jest can build the exact same schema/models with the LokiJS adapter without loading
 * the native SQLite module.
 */
export function createDatabase(adapter: DatabaseAdapter): Database {
  return new Database({ adapter, modelClasses });
}
