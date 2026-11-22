import { Q } from '@nozbe/watermelondb';
import type { Database } from '@nozbe/watermelondb';

import type { AppSetting, LocalSale } from './models';

/**
 * Local settings, device credentials and the sync cursor.
 *
 * Credentials live in the app-private WatermelonDB SQLite database. This is not
 * hardware-backed secure storage (no secure-storage dependency was added), but the
 * token is a revocable, store-scoped device credential rather than a user password.
 * The cursor lives here too, but it is only ever advanced inside the same
 * WatermelonDB write transaction that applies the events (see `applyCatalogPage`).
 */
export const SETTING_KEYS = {
  baseUrl: 'sync.base_url',
  deviceToken: 'sync.device_token',
  storeId: 'sync.store_id',
  cursor: 'sync.cursor',
  lastSyncedAt: 'sync.last_synced_at',
  inventorySnapshotWatermark: 'inventory.snapshot_watermark.',
  checkoutConfig: 'checkout.config',
} as const;

export interface DeviceConfig {
  baseUrl: string;
  token: string;
  storeId: string;
}

export async function readSetting(db: Database, key: string): Promise<string | null> {
  const rows = await db
    .get<AppSetting>('app_settings')
    .query(Q.where('setting_key', key))
    .fetch();
  return rows[0]?.value ?? null;
}

/** Must be called inside an existing `db.write` block. */
export async function setSettingInWriter(
  db: Database,
  key: string,
  value: string,
): Promise<void> {
  const collection = db.get<AppSetting>('app_settings');
  const rows = await collection.query(Q.where('setting_key', key)).fetch();
  if (rows[0]) {
    await rows[0].update((record) => {
      record.value = value;
    });
    return;
  }
  await collection.create((record) => {
    record.settingKey = key;
    record.value = value;
  });
}

export async function setSetting(
  db: Database,
  key: string,
  value: string,
): Promise<void> {
  await db.write(async () => {
    await setSettingInWriter(db, key, value);
  });
}

export async function loadDeviceConfig(db: Database): Promise<DeviceConfig | null> {
  const [baseUrl, token, storeId] = await Promise.all([
    readSetting(db, SETTING_KEYS.baseUrl),
    readSetting(db, SETTING_KEYS.deviceToken),
    readSetting(db, SETTING_KEYS.storeId),
  ]);

  if (!baseUrl || !token || !storeId) {
    return null;
  }
  return { baseUrl, token, storeId };
}

export async function saveDeviceConfig(
  db: Database,
  config: DeviceConfig,
): Promise<void> {
  await db.write(async () => {
    await setSettingInWriter(db, SETTING_KEYS.baseUrl, config.baseUrl);
    await setSettingInWriter(db, SETTING_KEYS.deviceToken, config.token);
    await setSettingInWriter(db, SETTING_KEYS.storeId, config.storeId);
  });
}

/** Cursor as a decimal string; "0" when no sync has completed. */
export async function readCursor(db: Database): Promise<string> {
  const raw = await readSetting(db, SETTING_KEYS.cursor);
  if (!raw || !/^[0-9]+$/.test(raw)) {
    return '0';
  }
  return raw;
}

/** Must be called inside an existing `db.write` block. */
export async function setCursorInWriter(db: Database, cursor: string): Promise<void> {
  await setSettingInWriter(db, SETTING_KEYS.cursor, cursor);
}

export async function readLastSyncedAt(db: Database): Promise<number | null> {
  const raw = await readSetting(db, SETTING_KEYS.lastSyncedAt);
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : null;
}

/**
 * Removes the device credential and every cached catalog row. Used when an operator
 * signs a terminal out or enrolls it against a different server/credential so that a
 * cursor from another tenant can never be reused.
 *
 * Local receipts are also cleared because they belong to the current device
 * enrollment. This is refused while any sale is still pending upload: a signed-out
 * terminal would otherwise strand a completed transaction that the server never saw.
 * Once every sale is confirmed, the server is the authoritative financial record.
 */
export async function resetLocalState(db: Database): Promise<void> {
  const pending = await db
    .get<LocalSale>('local_sales')
    .query(Q.where('status', Q.notEq('synced')))
    .fetchCount();
  if (pending > 0) {
    throw new Error(
      'This terminal still has sales waiting to upload. Connect to the server and retry before disconnecting.',
    );
  }

  await db.write(async () => {
    const tables = [
      'local_sale_tenders',
      'local_sale_lines',
      'local_sales',
      'products',
      'variants',
      'sync_events',
    ] as const;
    for (const table of tables) {
      const records = await db.get(table).query().fetch();
      for (const record of records) {
        await record.destroyPermanently();
      }
    }

    const settings = await db.get<AppSetting>('app_settings').query().fetch();
    for (const setting of settings) {
      await setting.destroyPermanently();
    }
  });
}
