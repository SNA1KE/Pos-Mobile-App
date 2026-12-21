import { Q } from '@nozbe/watermelondb';

import type { InventoryBalance, LocalSale, RemoteSale, RemoteSaleLine, StoreShift } from '../src/db/models';
import { readCursor } from '../src/db/settings';
import { applyEventsPage, applyInventorySnapshot } from '../src/sync/apply';
import type { CatalogEvent } from '../src/sync/types';
import { closeTestAdapter, createTestDatabase, makePage } from '../test-utils/catalog';

const STORE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VARIANT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let fixture: ReturnType<typeof createTestDatabase>;
beforeEach(() => {
  fixture = createTestDatabase();
});
afterEach(() => closeTestAdapter(fixture.adapter));

function saleEvent(position: number, saleId: string, clientSaleId: string): CatalogEvent {
  return {
    position: String(position),
    eventType: 'sale.completed',
    aggregateType: 'sale',
    aggregateId: saleId,
    createdAt: '2026-12-21T09:00:00.000Z',
    payload: {
      v: 3,
      saleId,
      saleNumber: 70 + position,
      storeId: STORE,
      employeeUserId: 'u1',
      shiftId: 's1',
      currencyCode: 'USD',
      currencyScale: 2,
      subtotal: '10',
      discountTotal: '0',
      taxTotal: '1',
      total: '11',
      clientSaleId,
      serverCreatedAt: '2026-12-21T09:00:00.000Z',
      lines: [
        {
          variantId: VARIANT,
          sku: 'COF',
          productName: 'Coffee',
          variantName: 'Regular',
          quantity: '1',
          unitPrice: '10',
          taxAmount: '1',
          lineTotal: '11',
        },
      ],
      tenders: [{ tenderType: 'cash', amount: '11' }],
    },
  };
}

function stockEvent(position: number, quantityAfter: string): CatalogEvent {
  return {
    position: String(position),
    eventType: 'inventory.balance_changed',
    aggregateType: 'inventory',
    aggregateId: VARIANT,
    createdAt: '2026-12-21T09:00:00.000Z',
    payload: { storeId: STORE, variantId: VARIANT, quantityAfter },
  };
}

const remoteSales = () => fixture.db.get<RemoteSale>('remote_sales').query().fetch();
const stock = async () =>
  (await fixture.db.get<InventoryBalance>('inventory_balances').query().fetch()).map(
    (row) => row.quantity,
  );

describe('sales from other tills', () => {
  it('stores a sale from another till once, with its items, even when delivered twice', async () => {
    const page = makePage([saleEvent(5, 'sale-b', 'client-b')]);
    await applyEventsPage(fixture.db, page);
    await applyEventsPage(fixture.db, page);

    const sales = await remoteSales();
    expect(sales).toHaveLength(1);
    expect(sales[0]).toMatchObject({ serverSaleNumber: 75, total: '11' });
    const lines = await fixture.db
      .get<RemoteSaleLine>('remote_sale_lines')
      .query(Q.where('remote_sale_server_id', 'sale-b'))
      .fetch();
    expect(lines.map((line) => [line.productName, line.quantity])).toEqual([['Coffee', '1']]);
    expect(await readCursor(fixture.db)).toBe('5');
  });

  it("matches this till's own sale instead of copying it, even before the upload answer arrived", async () => {
    await fixture.db.write(async () => {
      await fixture.db.get<LocalSale>('local_sales').create((record) => {
        record.clientSaleId = 'client-a';
        record.storeId = STORE;
        record.status = 'pending';
      });
    });

    await applyEventsPage(fixture.db, makePage([saleEvent(6, 'sale-a', 'client-a')]));

    expect(await remoteSales()).toHaveLength(0);
    const [own] = await fixture.db.get<LocalSale>('local_sales').query().fetch();
    expect(own).toMatchObject({ serverSaleId: 'sale-a', serverSaleNumber: 76, status: 'synced' });
  });
});

describe('stock on the till', () => {
  it('follows stock events in order and ignores an older one delivered late', async () => {
    await applyEventsPage(fixture.db, makePage([stockEvent(10, '9'), stockEvent(11, '8')]));
    expect(await stock()).toEqual(['8']);
    // A replayed older position is already in the ledger and changes nothing.
    await applyEventsPage(fixture.db, makePage([stockEvent(10, '9')], { cursor: 11 }));
    expect(await stock()).toEqual(['8']);
  });

  it('keeps a snapshot against events it already includes, without moving the event cursor', async () => {
    await applyInventorySnapshot(fixture.db, STORE, {
      schemaVersion: 1,
      snapshotId: 'snap-1',
      storeId: STORE,
      cursorWatermark: '20',
      balances: [{ variantId: VARIANT, quantity: '7', lowStockThreshold: null }],
    });
    expect(await readCursor(fixture.db)).not.toBe('20');

    // Position 15 is older than the snapshot: already counted, must not overwrite.
    await applyEventsPage(fixture.db, makePage([stockEvent(15, '12')]));
    expect(await stock()).toEqual(['7']);
    // Position 21 is newer: applies.
    await applyEventsPage(fixture.db, makePage([stockEvent(21, '6')]));
    expect(await stock()).toEqual(['6']);
  });
});

function shiftEvent(position: number, storeId: string, status: 'open' | 'closed', closedBy: string | null = null): CatalogEvent {
  return {
    position: String(position),
    eventType: status === 'open' ? 'shift.opened' : 'shift.closed',
    aggregateType: 'shift',
    aggregateId: 'shift-1',
    createdAt: '2026-12-21T09:00:00.000Z',
    payload: {
      v: 1,
      shiftId: 'shift-1',
      storeId,
      deviceId: 'till-b',
      employeeUserId: 'u2',
      status,
      openedAt: '2026-12-21T08:00:00.000Z',
      closedAt: status === 'closed' ? '2026-12-21T17:00:00.000Z' : null,
      closedBy,
    },
  };
}

describe('drawers and other stores', () => {
  const OTHER_STORE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const shifts = () => fixture.db.get<StoreShift>('store_shifts').query().fetch();

  it("ignores another store's sales and drawers but still moves the cursor past them", async () => {
    const otherSale = saleEvent(30, 'sale-x', 'client-x');
    (otherSale.payload as { storeId: string }).storeId = OTHER_STORE;
    await applyEventsPage(fixture.db, makePage([otherSale, shiftEvent(31, OTHER_STORE, 'open')]));
    expect(await remoteSales()).toHaveLength(0);
    expect(await shifts()).toHaveLength(0);
    expect(await readCursor(fixture.db)).toBe('31');
  });

  it('tracks a drawer from open to closed and never reopens it', async () => {
    await applyEventsPage(fixture.db, makePage([shiftEvent(40, STORE, 'open')]));
    expect((await shifts()).map((s) => s.status)).toEqual(['open']);
    await applyEventsPage(fixture.db, makePage([shiftEvent(41, STORE, 'closed', 'manager')]));
    // A late copy of the "opened" event at a new position must not reopen it.
    await applyEventsPage(fixture.db, makePage([shiftEvent(42, STORE, 'open')]));
    const [drawer] = await shifts();
    expect(drawer).toMatchObject({ status: 'closed', closedBy: 'manager', employeeUserId: 'u2' });
  });
});
