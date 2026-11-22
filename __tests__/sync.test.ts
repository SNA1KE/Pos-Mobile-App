import { createDatabase } from '../src/db/create';
import type { Product, Variant } from '../src/db/models';
import {
  loadDeviceConfig,
  readCursor,
  resetLocalState,
  saveDeviceConfig,
} from '../src/db/settings';
import { applyCatalogPage } from '../src/sync/apply';
import { SyncNetworkError } from '../src/sync/api';
import { syncCatalog } from '../src/sync/engine';
import { formatPrice, loadCatalog, searchCatalog } from '../src/sync/search';
import { CatalogProtocolError, parseCatalogPage } from '../src/sync/types';
import {
  closeTestAdapter,
  createTestDatabase,
  ISO_LATE,
  makeEvent,
  makePage,
  makeProduct,
  makeVariant,
  sequenceFetch,
  wirePage,
} from '../test-utils/catalog';

const TOKEN = 'x'.repeat(43);
const STORE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const openAdapters: ReturnType<typeof createTestDatabase>['adapter'][] = [];

function testDb(): ReturnType<typeof createTestDatabase> {
  const fixture = createTestDatabase();
  openAdapters.push(fixture.adapter);
  return fixture;
}

afterEach(() => {
  while (openAdapters.length > 0) {
    const adapter = openAdapters.pop();
    if (adapter) {
      closeTestAdapter(adapter);
    }
  }
});

async function products(db: ReturnType<typeof createTestDatabase>['db']): Promise<Product[]> {
  return db.get<Product>('products').query().fetch();
}

async function variants(db: ReturnType<typeof createTestDatabase>['db']): Promise<Variant[]> {
  return db.get<Variant>('variants').query().fetch();
}

describe('SYNC-01 local catalog application', () => {
  it('applies an event snapshot and advances the cursor atomically', async () => {
    const { db } = testDb();
    const remote = makeProduct(
      'p-1',
      'Espresso beans',
      [
        makeVariant('v-1', 'BEAN-1', {
          barcode: '0123456789012',
          sellingPrice: '12.500',
          archivedAt: null,
        }),
      ],
      { description: 'Dark roast' },
    );

    const result = await applyCatalogPage(db, makePage([makeEvent(1, remote)]));

    expect(result).toEqual({ applied: 1, skipped: 0, cursor: '1' });
    expect(await readCursor(db)).toBe('1');

    const storedProducts = await products(db);
    expect(storedProducts).toHaveLength(1);
    expect(storedProducts[0].externalRef).toBe('p-1');
    expect(storedProducts[0].id).not.toBe('p-1');
    expect(storedProducts[0].name).toBe('Espresso beans');
    expect(storedProducts[0].description).toBe('Dark roast');

    const storedVariants = await variants(db);
    expect(storedVariants).toHaveLength(1);
    expect(storedVariants[0].externalRef).toBe('v-1');
    expect(storedVariants[0].productExternalRef).toBe('p-1');
    expect(storedVariants[0].sellingPrice).toBe('12.500');
    expect(storedVariants[0].barcode).toBe('0123456789012');
  });

  it('is idempotent when the same page is delivered twice', async () => {
    const { db } = testDb();
    const remote = makeProduct('p-1', 'Tea', [makeVariant('v-1', 'TEA-1')]);
    const page = makePage([makeEvent(1, remote)]);

    await applyCatalogPage(db, page);
    const second = await applyCatalogPage(db, page);

    expect(second).toEqual({ applied: 0, skipped: 1, cursor: '1' });
    expect(await products(db)).toHaveLength(1);
    expect(await variants(db)).toHaveLength(1);
    expect(await readCursor(db)).toBe('1');
  });

  it('keeps one local product and applies the latest snapshot when it changed twice', async () => {
    const { db } = testDb();
    const first = makeProduct('p-1', 'Name v1', [
      makeVariant('v-1', 'SKU-1', { sellingPrice: '1.000' }),
    ]);

    await applyCatalogPage(db, makePage([makeEvent(1, first)]));
    const before = (await products(db))[0];
    const variantBefore = (await variants(db))[0];

    const second = makeProduct(
      'p-1',
      'Name v2',
      [makeVariant('v-1', 'SKU-1', { name: 'Large', sellingPrice: '2.500' })],
      { updatedAt: ISO_LATE, description: 'updated' },
    );
    await applyCatalogPage(
      db,
      makePage([makeEvent(2, second, 'product.updated')]),
    );

    const after = (await products(db))[0];
    expect(after.id).toBe(before.id);
    expect(after.name).toBe('Name v2');
    expect(after.description).toBe('updated');
    expect(await readCursor(db)).toBe('2');

    const variantAfter = (await variants(db))[0];
    expect(variantAfter.id).toBe(variantBefore.id);
    expect(variantAfter.name).toBe('Large');
    expect(variantAfter.sellingPrice).toBe('2.500');
  });

  it('applies every change in a page in position order (last snapshot wins)', async () => {
    const { db } = testDb();
    const v1 = makeProduct('p-1', 'One', [makeVariant('v-1', 'S-1')]);
    const v2 = makeProduct('p-1', 'Two', [makeVariant('v-1', 'S-1')], {
      updatedAt: ISO_LATE,
    });

    const result = await applyCatalogPage(
      db,
      makePage([makeEvent(1, v1), makeEvent(2, v2, 'product.updated')]),
    );

    expect(result).toEqual({ applied: 2, skipped: 0, cursor: '2' });
    expect((await products(db))[0].name).toBe('Two');
  });

  it('hides a local variant that disappears from the server snapshot', async () => {
    const { db } = testDb();
    const withTwo = makeProduct('p-1', 'Combo', [
      makeVariant('v-1', 'S-1'),
      makeVariant('v-2', 'S-2'),
    ]);
    await applyCatalogPage(db, makePage([makeEvent(1, withTwo)]));

    const withOne = makeProduct('p-1', 'Combo', [makeVariant('v-1', 'S-1')], {
      updatedAt: ISO_LATE,
    });
    await applyCatalogPage(db, makePage([makeEvent(2, withOne, 'product.updated')]));

    const stored = await variants(db);
    const removed = stored.find((variant) => variant.externalRef === 'v-2');
    expect(removed?.archivedAt).not.toBeNull();
    expect(stored).toHaveLength(2);
  });
});

describe('SYNC-01 sync engine', () => {
  it('follows hasMore and sends the exact continuation cursor', async () => {
    const { db } = testDb();
    const p1 = makeProduct('p-1', 'One', [makeVariant('v-1', 'S-1')]);
    const p2 = makeProduct('p-2', 'Two', [makeVariant('v-2', 'S-2')]);
    const p3 = makeProduct('p-3', 'Three', [makeVariant('v-3', 'S-3')]);

    const recorded = sequenceFetch([
      {
        page: makePage([makeEvent(1, p1), makeEvent(2, p2)], {
          hasMore: true,
          storeId: STORE,
        }),
      },
      {
        page: makePage([makeEvent(3, p3)], { hasMore: false, storeId: STORE }),
      },
    ]);

    const result = await syncCatalog({
      db,
      baseUrl: 'http://localhost:3000',
      token: TOKEN,
      fetchImpl: recorded.fetchImpl,
    });

    expect(result).toEqual({
      applied: 3,
      skipped: 0,
      pages: 2,
      cursor: '3',
      storeId: STORE,
    });
    expect(recorded.calls).toHaveLength(2);
    expect(recorded.calls[0]).toContain('cursor=0');
    expect(recorded.calls[1]).toContain('cursor=2');
    expect(await readCursor(db)).toBe('3');
    expect(await products(db)).toHaveLength(3);
  });

  it('resumes from the last committed page after an interruption/restart', async () => {
    const { adapter, db } = testDb();
    const p1 = makeProduct('p-1', 'One', [makeVariant('v-1', 'S-1')]);
    const p2 = makeProduct('p-2', 'Two', [makeVariant('v-2', 'S-2')]);

    const failing = sequenceFetch([
      {
        page: makePage([makeEvent(1, p1)], { hasMore: true, storeId: STORE }),
      },
      { error: new Error('connection dropped') },
    ]);

    await expect(
      syncCatalog({
        db,
        baseUrl: 'http://localhost:3000',
        token: TOKEN,
        fetchImpl: failing.fetchImpl,
      }),
    ).rejects.toBeInstanceOf(SyncNetworkError);

    expect(await readCursor(db)).toBe('1');
    expect(await products(db)).toHaveLength(1);

    // Simulate a process restart: a new Database over cloned persisted adapter data.
    const clone = await adapter.testClone();
    openAdapters.push(clone);
    const restarted = createDatabase(clone);
    expect(await readCursor(restarted)).toBe('1');
    expect(await products(restarted)).toHaveLength(1);

    const resume = sequenceFetch([
      {
        page: makePage([makeEvent(2, p2)], { hasMore: false, storeId: STORE }),
      },
    ]);
    const result = await syncCatalog({
      db: restarted,
      baseUrl: 'http://localhost:3000',
      token: TOKEN,
      fetchImpl: resume.fetchImpl,
    });

    expect(result).toEqual({
      applied: 1,
      skipped: 0,
      pages: 1,
      cursor: '2',
      storeId: STORE,
    });
    expect(await products(restarted)).toHaveLength(2);
  });

  it('does not regress the cursor or duplicate events when a page is replayed', async () => {
    const { db } = testDb();
    const p1 = makeProduct('p-1', 'One', [makeVariant('v-1', 'S-1')]);
    const page = makePage([makeEvent(1, p1)], { storeId: STORE });

    await applyCatalogPage(db, page);
    await applyCatalogPage(db, page);

    const replay = await syncCatalog({
      db,
      baseUrl: 'http://localhost:3000',
      token: TOKEN,
      fetchImpl: sequenceFetch([{ page: makePage([makeEvent(1, p1)], { storeId: STORE }) }])
        .fetchImpl,
    });

    expect(replay.applied).toBe(0);
    expect(replay.skipped).toBe(1);
    expect(replay.cursor).toBe('1');
    expect(await products(db)).toHaveLength(1);
  });
});

describe('SYNC-01 offline catalog and settings', () => {
  it('searches the cached catalog by name, SKU and barcode without a network', async () => {
    const { db } = testDb();
    const beans = makeProduct(
      'p-1',
      'Arabica beans',
      [makeVariant('v-1', 'COF-001', { barcode: '0123456789012', sellingPrice: '12.500' })],
      { description: 'Medium roast coffee' },
    );
    const decaf = makeProduct('p-2', 'Decaf beans', [
      makeVariant('v-2', 'COF-002', { barcode: '9999999999999' }),
    ], { description: 'Decaf coffee' });

    await applyCatalogPage(
      db,
      makePage([makeEvent(1, beans), makeEvent(2, decaf)]),
    );

    const entries = await loadCatalog(db);
    expect(entries).toHaveLength(2);

    expect(searchCatalog(entries, 'arabica').map((entry) => entry.product.externalRef)).toEqual([
      'p-1',
    ]);
    expect(searchCatalog(entries, 'cof-002').map((entry) => entry.product.externalRef)).toEqual([
      'p-2',
    ]);
    expect(searchCatalog(entries, '999999').map((entry) => entry.product.externalRef)).toEqual([
      'p-2',
    ]);
    expect(searchCatalog(entries, 'coffee')).toHaveLength(2);
    expect(searchCatalog(entries, '   ')).toHaveLength(2);

    expect(formatPrice('12.500')).toBe('12.5');
    expect(formatPrice('10.000')).toBe('10');
    expect(formatPrice('7')).toBe('7');
  });

  it('persists, loads and clears device configuration and the catalog', async () => {
    const { db } = testDb();
    const remote = makeProduct('p-1', 'One', [makeVariant('v-1', 'S-1')]);
    await applyCatalogPage(db, makePage([makeEvent(1, remote)]));

    expect(await loadDeviceConfig(db)).toBeNull();
    await saveDeviceConfig(db, {
      baseUrl: 'http://10.0.2.2:3000',
      token: TOKEN,
      storeId: STORE,
    });
    expect(await loadDeviceConfig(db)).toEqual({
      baseUrl: 'http://10.0.2.2:3000',
      token: TOKEN,
      storeId: STORE,
    });

    await resetLocalState(db);
    expect(await loadDeviceConfig(db)).toBeNull();
    expect(await readCursor(db)).toBe('0');
    expect(await products(db)).toHaveLength(0);
    expect(await variants(db)).toHaveLength(0);
  });
});

describe('SYNC-01 protocol validation', () => {
  it('rejects a cursor that does not match the last event', () => {
    const remote = makeProduct('p-1', 'One', [makeVariant('v-1', 'S-1')]);
    const page = makePage([makeEvent(1, remote)], { cursor: 5 });
    expect(() => parseCatalogPage(wirePage(page))).toThrow(CatalogProtocolError);
  });

  it('rejects an unsupported schema version and unordered events', () => {
    const remote = makeProduct('p-1', 'One', [makeVariant('v-1', 'S-1')]);
    const base = wirePage(makePage([makeEvent(1, remote)]));

    expect(() => parseCatalogPage({ ...base, schemaVersion: 2 })).toThrow(
      CatalogProtocolError,
    );
    expect(() =>
      parseCatalogPage(
        wirePage(makePage([makeEvent(2, remote), makeEvent(1, remote)], { cursor: '2' })),
      ),
    ).toThrow(CatalogProtocolError);
  });
});
