import { Q } from '@nozbe/watermelondb';
import type { Database } from '@nozbe/watermelondb';

import { InventoryBalance, LocalSale, Product, RemoteSale, RemoteSaleLine, RemoteSaleTender, StoreShift, SyncEvent, Variant } from '../db/models';
import type { InventorySnapshotResponse } from './api';
import { readCursor, readSetting, setCursorInWriter, setSettingInWriter, SETTING_KEYS } from '../db/settings';

import type { CatalogEvent, CatalogPage, RemoteProduct, RemoteVariant } from './types';
import { CatalogProtocolError } from './types';

/**
 * Applies one page of catalog events exactly once per local database.
 *
 * Everything runs inside a single WatermelonDB writer transaction:
 *   - each event is checked against the local `sync_events` ledger;
 *   - the product/variant snapshots are upserted by server UUID (`external_ref`);
 *   - the ledger row and the cursor are written last.
 *
 * If the process dies mid-page, SQLite rolls the whole page back, so the cursor cannot
 * point past data that was not written. Re-delivery of the same page is a no-op for
 * already-recorded positions. This is at-least-once delivery with an idempotent local
 * apply, not an exactly-once claim.
 */
export interface ApplyPageResult {
  applied: number;
  skipped: number;
  cursor: string;
}

export async function applyCatalogPage(
  db: Database,
  page: CatalogPage,
): Promise<ApplyPageResult> {
  return applyEventsPage(db, page);
}

export async function applyEventsPage(
  db: Database,
  page: CatalogPage,
): Promise<ApplyPageResult> {
  return db.write(async () => {
    const currentCursor = await readCursor(db);
    let applied = 0;
    let skipped = 0;

    for (const event of page.events) {
      const alreadyApplied = await db
        .get<SyncEvent>('sync_events')
        .query(Q.where('position', event.position))
        .fetchCount();

      if (alreadyApplied > 0) {
        skipped += 1;
        continue;
      }

      // Dispatch by aggregate type. Unknown types are NOT silently skipped —
      // throw so the cursor does not advance past an unhandled event.
      if (event.aggregateType === 'product') {
        if (!event.product) {
          throw new CatalogProtocolError('product event missing product payload');
        }
        await upsertProduct(db, event.product);
      } else if (event.aggregateType === 'sale' || event.aggregateType === 'shift') {
        // Events cover the whole business; a till keeps only its own store's sales and drawers.
        const storeId = (event.payload as { storeId?: unknown }).storeId;
        if (storeId === page.storeId) {
          await (event.aggregateType === 'sale'
            ? applySaleCompletedEvent(db, event)
            : applyShiftEvent(db, event));
        }
      } else if (event.aggregateType === 'inventory') {
        await applyInventoryAdjustedEvent(db, event);
      } else {
        throw new CatalogProtocolError(
          `Unsupported aggregate type: ${event.aggregateType}`,
        );
      }

      const events = db.get<SyncEvent>('sync_events');
      await events.create((record) => {
        record.position = event.position;
        record.eventType = event.eventType;
        record.appliedAt = Date.now();
      });
      applied += 1;
    }

    // Decimal-string comparison (no Number conversion) to preserve precision.
    const nextCursor =
      BigInt(page.cursor) > BigInt(currentCursor) ? page.cursor : currentCursor;
    if (nextCursor !== currentCursor) {
      await setCursorInWriter(db, nextCursor);
    }

    return { applied, skipped, cursor: nextCursor };
  });
}

export interface ApplySnapshotResult {
  applied: number;
  watermark: string;
}

export async function applyInventorySnapshot(
  db: Database,
  storeId: string,
  snapshot: InventorySnapshotResponse,
): Promise<ApplySnapshotResult> {
  if (snapshot.storeId !== storeId) {
    throw new CatalogProtocolError('Snapshot store does not match expected store.');
  }
  if (snapshot.schemaVersion !== 1) {
    throw new CatalogProtocolError('Unsupported snapshot schema version.');
  }
  if (!/^\d+$/.test(snapshot.cursorWatermark)) {
    throw new CatalogProtocolError('Invalid snapshot watermark.');
  }

  return db.write(async () => {
    const balances = db.get<InventoryBalance>('inventory_balances');
    const existing = await balances.query(Q.where('store_id', storeId)).fetch();
    for (const rec of existing) {
      await rec.destroyPermanently();
    }
    for (const bal of snapshot.balances) {
      await balances.create((record) => {
        record.storeId = storeId;
        record.variantExternalRef = bal.variantId;
        record.quantity = bal.quantity;
        record.lastAppliedPosition = snapshot.cursorWatermark;
      });
    }
    const key = `${SETTING_KEYS.inventorySnapshotWatermark}${storeId}`;
    await setSettingInWriter(db, key, snapshot.cursorWatermark);
    await setSettingInWriter(db, `inventory.snapshot_id.${storeId}`, snapshot.snapshotId);

    return { applied: snapshot.balances.length, watermark: snapshot.cursorWatermark };
  });
}

async function applySaleCompletedEvent(db: Database, event: CatalogEvent): Promise<void> {
  const payload = event.payload as Record<string, unknown>;
  const serverSaleId = String(payload.saleId ?? event.aggregateId);
  const clientSaleId = payload.clientSaleId ? String(payload.clientSaleId) : null;

  // Same-device reconciliation: if this sale originated on this device, the
  // LocalSale already exists and was marked synced with the serverSaleId. Do
  // not create a duplicate RemoteSale; just record the event in the ledger.
  if (clientSaleId) {
    const localSales = await db
      .get<LocalSale>('local_sales')
      .query(Q.where('client_sale_id', clientSaleId))
      .fetch();
    if (localSales.length > 0) {
      const local = localSales[0];
      if (local.serverSaleId && local.serverSaleId !== serverSaleId) {
        throw new CatalogProtocolError(
          'IDEMPOTENCY_CONFLICT: client sale maps to a different server sale',
        );
      }
      // Reconcile: ensure the local sale carries the server identity.
      if (!local.serverSaleId) {
        await local.update((record) => {
          record.serverSaleId = serverSaleId;
          record.serverSaleNumber = Number(payload.saleNumber ?? 0);
          record.status = 'synced';
        });
      }
      return; // Skip RemoteSale creation.
    }
  }

  // Idempotency: if already stored as RemoteSale, skip.
  const existing = await db
    .get<RemoteSale>('remote_sales')
    .query(Q.where('server_sale_id', serverSaleId))
    .fetch();
  if (existing.length > 0) {
    // Conflict check: same server sale but different client sale id.
    if (clientSaleId && existing[0].clientSaleId && existing[0].clientSaleId !== clientSaleId) {
      throw new CatalogProtocolError(
        'IDEMPOTENCY_CONFLICT: server sale maps to a different client sale',
      );
    }
    return;
  }
  await db.get<RemoteSale>('remote_sales').create((record) => {
    record.serverSaleId = serverSaleId;
    record.serverSaleNumber = Number(payload.saleNumber ?? 0);
    record.storeId = String(payload.storeId ?? '');
    record.employeeUserId = String(payload.employeeUserId ?? '');
    record.shiftId = payload.shiftId ? String(payload.shiftId) : null;
    record.currencyCode = String(payload.currencyCode ?? 'USD');
    record.currencyScale = Number(payload.currencyScale ?? 2);
    record.subtotal = String(payload.subtotal ?? '0');
    record.taxTotal = String(payload.taxTotal ?? '0');
    record.discountTotal = String(payload.discountTotal ?? '0');
    record.total = String(payload.total ?? '0');
    record.status = String(payload.status ?? 'completed');
    record.clientSaleId = payload.clientSaleId ? String(payload.clientSaleId) : null;
    record.sourceEventPosition = event.position;
    record.serverCreatedAt = Date.parse(String(payload.serverCreatedAt ?? new Date().toISOString()));
    record.appliedAt = Date.now();
  });
  // Lines
  const lines = Array.isArray(payload.lines) ? payload.lines : [];
  for (const line of lines) {
    const l = line as Record<string, unknown>;
    await db.get<RemoteSaleLine>('remote_sale_lines').create((record) => {
      record.remoteSaleServerId = serverSaleId;
      record.variantExternalRef = l.variantId ? String(l.variantId) : null;
      record.sku = String(l.sku ?? '');
      record.productName = String(l.productName ?? '');
      record.variantName = l.variantName ? String(l.variantName) : null;
      record.quantity = String(l.quantity ?? '0');
      record.unitPrice = String(l.unitPrice ?? '0');
      record.taxAmount = String(l.taxAmount ?? '0');
      record.lineTotal = String(l.lineTotal ?? '0');
    });
  }
  // Tenders
  const tenders = Array.isArray(payload.tenders) ? payload.tenders : [];
  for (const tender of tenders) {
    const t = tender as Record<string, unknown>;
    await db.get<RemoteSaleTender>('remote_sale_tenders').create((record) => {
      record.remoteSaleServerId = serverSaleId;
      record.tenderType = String(t.tenderType ?? 'cash');
      record.amount = String(t.amount ?? '0');
      record.reference = t.reference ? String(t.reference) : null;
    });
  }
}

async function applyShiftEvent(db: Database, event: CatalogEvent): Promise<void> {
  const p = event.payload as Record<string, unknown>;
  const shiftId = String(p.shiftId ?? event.aggregateId);
  const values = (record: StoreShift) => {
    record.status = String(p.status ?? 'open');
    record.closedAt = p.closedAt ? Date.parse(String(p.closedAt)) : null;
    record.closedBy = p.closedBy ? String(p.closedBy) : null;
  };
  const [existing] = await db
    .get<StoreShift>('store_shifts')
    .query(Q.where('shift_id', shiftId))
    .fetch();
  if (existing) {
    // A closed drawer never reopens, whatever order events are replayed in.
    if (existing.status !== 'closed') {
      await existing.update(values);
    }
    return;
  }
  await db.get<StoreShift>('store_shifts').create((record) => {
    record.shiftId = shiftId;
    record.storeId = String(p.storeId);
    record.deviceId = String(p.deviceId ?? '');
    record.employeeUserId = String(p.employeeUserId ?? '');
    record.openedAt = Date.parse(String(p.openedAt));
    values(record);
  });
}

async function applyInventoryAdjustedEvent(db: Database, event: CatalogEvent): Promise<void> {
  const payload = event.payload as Record<string, unknown>;
  const storeId = String(payload.storeId ?? '');
  const variantRef = String(payload.variantId ?? event.aggregateId);
  const balance = String(payload.resultingBalance ?? payload.quantityAfter ?? '0');
  const position = event.position;

  // Check snapshot watermark: if event position <= watermark, don't overwrite snapshot.
  const watermarkKey = `${SETTING_KEYS.inventorySnapshotWatermark}${storeId}`;
  const watermark = await readSetting(db, watermarkKey);
  const hasSnapshot = watermark !== null && /^\d+$/.test(watermark);

  const balances = db.get<InventoryBalance>('inventory_balances');
  const existing = await balances
    .query(Q.where('store_id', storeId), Q.where('variant_external_ref', variantRef))
    .fetch();

  if (existing.length > 0) {
    const rec = existing[0];
    // Idempotency: if already applied at this or later position, skip.
    if (BigInt(rec.lastAppliedPosition) >= BigInt(position)) {
      return;
    }
    // If a snapshot exists and event is at or below watermark, skip balance update
    // but still record the event in the ledger (handled by caller).
    if (hasSnapshot && BigInt(position) <= BigInt(watermark!)) {
      return;
    }
    await rec.update((r) => {
      r.quantity = balance;
      r.lastAppliedPosition = position;
    });
  } else {
    if (hasSnapshot && BigInt(position) <= BigInt(watermark!)) {
      // Below watermark with no existing balance — snapshot should have set it.
      // Skip to avoid stale overwrite.
      return;
    }
    await balances.create((record) => {
      record.storeId = storeId;
      record.variantExternalRef = variantRef;
      record.quantity = balance;
      record.lastAppliedPosition = position;
    });
  }
}

function toMillis(value: string | null): number | null {
  return value === null ? null : Date.parse(value);
}

function variantValues(variant: RemoteVariant, updatedAt: number) {
  return {
    name: variant.name,
    sku: variant.sku,
    barcode: variant.barcode,
    sellingPrice: variant.sellingPrice,
    cost: variant.cost,
    attributesJson: variant.attributes ? JSON.stringify(variant.attributes) : null,
    archivedAt: toMillis(variant.archivedAt),
    remoteUpdatedAt: updatedAt,
  };
}

async function upsertProduct(db: Database, remote: RemoteProduct): Promise<void> {
  const products = db.get<Product>('products');
  const existingProducts = await products
    .query(Q.where('external_ref', remote.id))
    .fetch();

  const productValues = {
    name: remote.name,
    description: remote.description,
    archivedAt: toMillis(remote.archivedAt),
    remoteCreatedAt: Date.parse(remote.createdAt),
    remoteUpdatedAt: Date.parse(remote.updatedAt),
  };

  if (existingProducts[0]) {
    await existingProducts[0].update((record) => {
      record.name = productValues.name;
      record.description = productValues.description;
      record.archivedAt = productValues.archivedAt;
      record.remoteCreatedAt = productValues.remoteCreatedAt;
      record.remoteUpdatedAt = productValues.remoteUpdatedAt;
    });
  } else {
    await products.create((record) => {
      record.externalRef = remote.id;
      record.name = productValues.name;
      record.description = productValues.description;
      record.archivedAt = productValues.archivedAt;
      record.remoteCreatedAt = productValues.remoteCreatedAt;
      record.remoteUpdatedAt = productValues.remoteUpdatedAt;
    });
  }

  await reconcileVariants(db, remote);
}

async function reconcileVariants(db: Database, remote: RemoteProduct): Promise<void> {
  const variants = db.get<Variant>('variants');
  const existing = await variants
    .query(Q.where('product_external_ref', remote.id))
    .fetch();
  const byExternalRef = new Map(existing.map((variant) => [variant.externalRef, variant]));
  const updatedAt = Date.parse(remote.updatedAt);

  const seen = new Set<string>();
  for (const remoteVariant of remote.variants) {
    seen.add(remoteVariant.id);
    const values = variantValues(remoteVariant, updatedAt);
    const local = byExternalRef.get(remoteVariant.id);

    if (local) {
      await local.update((record) => {
        record.name = values.name;
        record.sku = values.sku;
        record.barcode = values.barcode;
        record.sellingPrice = values.sellingPrice;
        record.cost = values.cost;
        record.attributesJson = values.attributesJson;
        record.archivedAt = values.archivedAt;
        record.remoteUpdatedAt = values.remoteUpdatedAt;
      });
      continue;
    }

    await variants.create((record) => {
      record.externalRef = remoteVariant.id;
      record.productExternalRef = remote.id;
      record.name = values.name;
      record.sku = values.sku;
      record.barcode = values.barcode;
      record.sellingPrice = values.sellingPrice;
      record.cost = values.cost;
      record.attributesJson = values.attributesJson;
      record.archivedAt = values.archivedAt;
      record.remoteUpdatedAt = values.remoteUpdatedAt;
    });
  }

  // The server snapshot is complete. A local variant that disappeared from it is
  // hidden rather than deleted so an interrupted/older snapshot cannot make a SKU
  // vanish from the cache unexpectedly. (The catalog API archives, not deletes.)
  for (const local of existing) {
    if (!seen.has(local.externalRef) && local.archivedAt === null) {
      await local.update((record) => {
        record.archivedAt = updatedAt;
      });
    }
  }
}
