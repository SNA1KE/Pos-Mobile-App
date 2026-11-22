import { createDatabase } from '../src/db/create';
import type { LocalSale } from '../src/db/models';
import { resetLocalState } from '../src/db/settings';
import {
  fetchCheckoutConfig,
  SaleUploadRejectedError,
  submitSale,
} from '../src/sales/api';
import { loadCheckoutConfig, saveCheckoutConfig, syncCheckoutConfig } from '../src/sales/config';
import { formatTaxRatePercent } from '../src/sales/format';
import {
  addQuantityWhole,
  countPendingLocalSales,
  createLocalSale,
  getLocalSale,
  listLocalSales,
  listPendingLocalSales,
  previewSale,
  SaleValidationError,
  toSaleInput,
} from '../src/sales/local';
import {
  calculateLine,
  calculateTotals,
  compareMoney,
  multiplyMoney,
  roundToScale,
} from '../src/sales/money';
import {
  configIsReady,
  parseCheckoutConfigResponse,
  SaleProtocolError,
} from '../src/sales/types';
import { syncPendingSales, uploadLocalSale } from '../src/sales/upload';
import { SyncUnauthorizedError } from '../src/sync/api';
import {
  cashTender,
  checkoutConfig,
  CLIENT_SALE_ID,
  configFetch,
  employee,
  EMPLOYEE_SESSION_ID,
  EMPLOYEE_SESSION_TOKEN,
  FakeSaleServer,
  saleInput,
  saleLine,
  settings,
  SHIFT_ID,
  STORE_ID,
} from '../test-utils/sales';
import type { Employee } from '../src/sales/types';
import { closeTestAdapter, createTestDatabase } from '../test-utils/catalog';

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

async function makeSale(
  db: ReturnType<typeof createTestDatabase>['db'],
  overrides: Partial<Parameters<typeof createLocalSale>[1]> = {},
) {
  return createLocalSale(db, {
    config: checkoutConfig(),
    employee: employee(),
    shiftId: SHIFT_ID,
    employeeSessionId: EMPLOYEE_SESSION_ID,
    employeeSessionToken: EMPLOYEE_SESSION_TOKEN,
    lines: [saleLine()],
    tenders: cashTender('11'),
    clientSaleId: CLIENT_SALE_ID,
    createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
    ...overrides,
  });
}

async function localSaleCount(db: ReturnType<typeof createTestDatabase>['db']): Promise<number> {
  return db.get<LocalSale>('local_sales').query().fetchCount();
}

function uploadOptions(db: ReturnType<typeof createTestDatabase>['db'], server: FakeSaleServer) {
  return {
    db,
    baseUrl: 'http://server.test',
    token: 'x'.repeat(43),
    fetchImpl: server.fetchImpl,
  };
}

describe('SALE-01 exact money and quantities', () => {
  it('calculates tax-exclusive, inclusive and zero-scale receipts exactly', () => {
    expect(
      calculateLine({
        unitPrice: '10',
        quantity: '2',
        currencyScale: 2,
        taxRate: '0.1',
        taxInclusive: false,
      }),
    ).toEqual({ gross: '20', discount: '0', subtotal: '20', tax: '2', total: '22' });

    expect(
      calculateLine({
        unitPrice: '11',
        quantity: '1',
        currencyScale: 2,
        taxRate: '0.1',
        taxInclusive: true,
      }),
    ).toEqual({ gross: '11', discount: '0', subtotal: '10', tax: '1', total: '11' });

    expect(
      calculateLine({
        unitPrice: '10',
        quantity: '1',
        currencyScale: 0,
        taxRate: '0.1',
        taxInclusive: false,
      }),
    ).toEqual({ gross: '10', discount: '0', subtotal: '10', tax: '1', total: '11' });
  });

  it('rounds half up and supports four-decimal currencies without floats', () => {
    expect(roundToScale('0.005', 2)).toBe('0.01');
    expect(multiplyMoney('0.00005', '1', 4)).toBe('0.0001');
    expect(
      calculateLine({
        unitPrice: '0.1000',
        quantity: '3',
        currencyScale: 4,
        taxRate: '0.0825',
        taxInclusive: false,
      }).total,
    ).toBe('0.3248');
    expect(formatTaxRatePercent('0.0825')).toBe('8.25%');
    expect(formatTaxRatePercent('1')).toBe('100%');
  });

  it('adds whole quantity units exactly for fractional quantities', () => {
    expect(addQuantityWhole('1.25', 1)).toBe('2.25');
    expect(addQuantityWhole('0.999999999999', 1)).toBe('1.999999999999');
    expect(addQuantityWhole('2', 3)).toBe('5');
  });

  it('aggregates line totals exactly', () => {
    const first = calculateLine({
      unitPrice: '0.1',
      quantity: '3',
      currencyScale: 2,
      taxRate: '0',
      taxInclusive: false,
    });
    const second = calculateLine({
      unitPrice: '0.2',
      quantity: '1',
      currencyScale: 2,
      taxRate: '0',
      taxInclusive: false,
    });
    expect(calculateTotals([first, second], 2)).toEqual({
      subtotal: '0.5',
      discountTotal: '0',
      taxTotal: '0',
      total: '0.5',
    });
  });
});

describe('SALE-01 checkout configuration', () => {
  it('rejects malformed configuration instead of inventing defaults', () => {
    expect(() =>
      parseCheckoutConfigResponse({
        config: {
          storeId: STORE_ID,
          storeName: 'Test',
          settings: { ...settings(), currencyScale: 5 },
          employees: [employee()],
        },
      }),
    ).toThrow(SaleProtocolError);

    expect(() =>
      parseCheckoutConfigResponse({
        config: {
          storeId: STORE_ID,
          storeName: 'Test',
          settings: { ...settings(), taxRounding: 'bankers' },
          employees: [employee()],
        },
      }),
    ).toThrow(SaleProtocolError);

    expect(() =>
      parseCheckoutConfigResponse({
        config: {
          storeId: STORE_ID,
          storeName: 'Test',
          settings: { ...settings(), taxRate: '1.1' },
          employees: [employee()],
        },
      }),
    ).toThrow(SaleProtocolError);
  });

  it('permits a cached snapshot with no settings but keeps checkout disabled', () => {
    const parsed = parseCheckoutConfigResponse({
      config: {
        storeId: STORE_ID,
        storeName: 'Test',
        settings: null,
        employees: [employee()],
      },
    });
    expect(parsed.settings).toBeNull();
    expect(configIsReady({ ...parsed, fetchedAt: 1 })).toBe(false);
  });

  it('persists a validated snapshot and refuses a different store', async () => {
    const { db } = testDb();
    const initial = checkoutConfig();
    await saveCheckoutConfig(db, initial);

    const remote = {
      storeId: STORE_ID,
      storeName: 'Renamed store',
      settings: settings({ currencyScale: 3 }),
      employees: [employee()],
    };
    const fetch = configFetch(remote);
    const synced = await syncCheckoutConfig({
      db,
      baseUrl: 'http://server.test',
      token: 'x'.repeat(43),
      expectedStoreId: STORE_ID,
      fetchImpl: fetch,
    });
    expect(synced.settings?.currencyScale).toBe(3);
    expect(fetch.calls).toBe(1);
    expect((await loadCheckoutConfig(db))?.settings?.currencyScale).toBe(3);

    const otherStore = {
      ...remote,
      storeId: '99999999-9999-4999-8999-999999999999',
      settings: settings({ storeId: '99999999-9999-4999-8999-999999999999' }),
    };
    await expect(
      syncCheckoutConfig({
        db,
        baseUrl: 'http://server.test',
        token: 'x'.repeat(43),
        expectedStoreId: STORE_ID,
        fetchImpl: configFetch(otherStore),
      }),
    ).rejects.toBeInstanceOf(SaleProtocolError);

    expect((await loadCheckoutConfig(db))?.storeName).toBe('Renamed store');
  });

  it('parses the checkout-config endpoint', async () => {
    const remote = {
      storeId: STORE_ID,
      storeName: 'Endpoint store',
      settings: settings(),
      employees: [employee()],
    };
    const result = await fetchCheckoutConfig({
      baseUrl: 'http://server.test/',
      token: 'x'.repeat(43),
      fetchImpl: configFetch(remote),
    });
    expect(result.storeName).toBe('Endpoint store');
    expect(result.settings?.taxRate).toBe('0.1');
  });
});

describe('SALE-01 local commit and receipt snapshots', () => {
  it('writes sale, immutable lines and tenders in one local commit', async () => {
    const { db } = testDb();
    const detail = await makeSale(db, {
      lines: [saleLine({ quantity: '2', unitPrice: '10' })],
      tenders: cashTender('22'),
    });

    expect(detail.sale.status).toBe('pending');
    expect(detail.sale.storeName).toBe('Test Store');
    expect(detail.sale.employeeEmail).toBe('owner@example.test');
    expect(detail.sale.shiftId).toBe(SHIFT_ID);
    expect(detail.sale.employeeSessionId).toBe(EMPLOYEE_SESSION_ID);
    expect(detail.sale.employeeSessionToken).toBe(EMPLOYEE_SESSION_TOKEN);
    expect(toSaleInput(detail).shiftId).toBe(SHIFT_ID);
    expect(detail.sale.subtotal).toBe('20');
    expect(detail.sale.taxTotal).toBe('2');
    expect(detail.sale.total).toBe('22');
    expect(detail.sale.tendersTotal).toBe('22');
    expect(detail.sale.changeTotal).toBe('0');
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0].quantity).toBe('2');
    expect(detail.lines[0].unitPrice).toBe('10');
    expect(detail.lines[0].sku).toBe('SKU-1');
    expect(detail.lines[0].productName).toBe('Coffee');
    expect(detail.lines[0].lineTotal).toBe('22');
    expect(detail.tenders[0].tenderType).toBe('cash');

    expect(await listLocalSales(db)).toHaveLength(1);
    expect(await countPendingLocalSales(db)).toBe(1);
    expect(await localSaleCount(db)).toBe(1);
  });

  it('keeps the receipt snapshot when checkout settings change later', async () => {
    const { db } = testDb();
    await makeSale(db);
    const changedConfig = checkoutConfig({
      settings: settings({ taxRate: '0.5', currencyScale: 4 }),
    });
    const detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(changedConfig.settings?.taxRate).toBe('0.5');
    expect(detail?.sale.taxRate).toBe('0.1');
    expect(detail?.sale.currencyScale).toBe(2);
    expect(detail?.sale.total).toBe('11');
    expect(toSaleInput(detail!).taxRate).toBe('0.1');
  });

  it('produces exact change only for cash and validates references', async () => {
    const { db } = testDb();
    const overpaid = await makeSale(db, { tenders: cashTender('20') });
    expect(overpaid.sale.changeTotal).toBe('9');

    await expect(
      makeSale(db, {
        clientSaleId: '66666666-6666-4666-8666-666666666666',
        tenders: [
          { tenderType: 'check', amount: '20', reference: 'CHK-1', externalResult: null },
        ],
      }),
    ).rejects.toBeInstanceOf(SaleValidationError);

    await expect(
      makeSale(db, {
        clientSaleId: '77777777-7777-4777-8777-777777777777',
        tenders: [{ tenderType: 'check', amount: '11', reference: null, externalResult: null }],
      }),
    ).rejects.toBeInstanceOf(SaleValidationError);

    await expect(
      makeSale(db, {
        clientSaleId: '88888888-8888-4888-8888-888888888888',
        tenders: cashTender('10'),
      }),
    ).rejects.toBeInstanceOf(SaleValidationError);

    expect(await localSaleCount(db)).toBe(1);
  });

  it('rejects duplicate lines, invalid quantities and missing checkout settings before writing', async () => {
    const { db } = testDb();
    await expect(
      makeSale(db, { lines: [saleLine(), saleLine()] }),
    ).rejects.toBeInstanceOf(SaleValidationError);
    await expect(
      makeSale(db, { lines: [saleLine({ quantity: '0' })] }),
    ).rejects.toBeInstanceOf(SaleValidationError);
    await expect(
      makeSale(db, {
        lines: [saleLine({ quantity: '1.1234567890123' })],
      }),
    ).rejects.toBeInstanceOf(SaleValidationError);
    await expect(
      makeSale(db, {
        config: checkoutConfig({ settings: null }),
      }),
    ).rejects.toBeInstanceOf(SaleValidationError);
    expect(await localSaleCount(db)).toBe(0);

    const config = checkoutConfig();
    expect(() => previewSale(config, [saleLine({ quantity: 'bad' })])).toThrow(
      SaleValidationError,
    );
  });

  it('rejects an employee that is not active in the cached list', async () => {
    const { db } = testDb();
    const other: Employee = {
      id: '99999999-9999-4999-8999-999999999999',
      email: 'other@example.test',
      role: 'cashier',
      displayName: null,
    };
    await expect(makeSale(db, { employee: other })).rejects.toBeInstanceOf(SaleValidationError);
    expect(await localSaleCount(db)).toBe(0);
  });

  it('survives a process restart with the receipt and pending upload intact', async () => {
    const { db, adapter } = testDb();
    await makeSale(db, {
      lines: [saleLine({ quantity: '2' })],
      tenders: cashTender('22'),
    });

    const clone = await adapter.testClone();
    openAdapters.push(clone);
    const restarted = createDatabase(clone);

    const detail = await getLocalSale(restarted, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('pending');
    expect(detail?.sale.total).toBe('22');
    expect(detail?.lines[0].quantity).toBe('2');
    expect(detail?.tenders[0].amount).toBe('22');
    expect(await listPendingLocalSales(restarted)).toHaveLength(1);

    const server = new FakeSaleServer();
    const result = await syncPendingSales(uploadOptions(restarted, server));
    expect(result.synced).toBe(1);
    expect(server.count).toBe(1);
    expect((await getLocalSale(restarted, CLIENT_SALE_ID))?.sale.status).toBe('synced');
  });
});

describe('SALE-01 upload: at-least-once delivery and permanent rejection', () => {
  it('uploads multiple complete sales as one batch and records mixed results', async () => {
    const { db } = testDb();
    await makeSale(db);
    const secondId = '55555555-5555-4555-8555-555555555556';
    await makeSale(db, {
      clientSaleId: secondId,
      createdAt: Date.parse('2026-01-01T00:00:01.000Z'),
    });
    let calls = 0;
    const fetchImpl = async (
      _url: string,
      init?: { body?: string },
    ) => {
      calls += 1;
      const body = JSON.parse(init?.body ?? '{}') as {
        sales: Array<{ sale: { clientSaleId: string } }>;
      };
      expect(body.sales).toHaveLength(2);
      const ids = body.sales.map((item) => item.sale.clientSaleId);
      return {
        ok: false,
        status: 207,
        json: async () => ({
          schemaVersion: 1,
          results: [
            {
              index: 0,
              clientSaleId: ids[0],
              status: 'accepted',
              idempotentReplay: false,
              sale: {
                id: 'server-sale-100',
                saleNumber: 100,
                clientSaleId: ids[0],
                status: 'completed',
                serverCreatedAt: '2026-01-01T00:00:01.000Z',
              },
            },
            {
              index: 1,
              clientSaleId: ids[1],
              status: 'rejected',
              code: 'PRICE_CHANGED',
              error: 'The catalog price changed.',
            },
          ],
          accepted: 1,
          rejected: 1,
        }),
      };
    };

    const result = await syncPendingSales({
      db,
      baseUrl: 'http://server.test',
      token: 'x'.repeat(43),
      fetchImpl,
    });

    expect(calls).toBe(1);
    expect(result).toMatchObject({
      attempted: 2,
      synced: 1,
      rejected: 1,
      conflict: 0,
      failed: 0,
    });
    expect((await getLocalSale(db, CLIENT_SALE_ID))?.sale.status).toBe('synced');
    expect((await getLocalSale(db, secondId))?.sale.lastErrorCode).toBe('PRICE_CHANGED');
  });

  it('splits a transport-failed batch and isolates the failing atomic sale', async () => {
    const { db } = testDb();
    await makeSale(db);
    const secondId = '55555555-5555-4555-8555-555555555556';
    await makeSale(db, {
      clientSaleId: secondId,
      createdAt: Date.parse('2026-01-01T00:00:01.000Z'),
    });
    const calls: string[][] = [];
    const fetchImpl = async (
      _url: string,
      init?: { body?: string },
    ) => {
      const body = JSON.parse(init?.body ?? '{}') as {
        sales: Array<{ sale: { clientSaleId: string } }>;
      };
      const ids = body.sales.map((item) => item.sale.clientSaleId);
      calls.push(ids);
      if (ids.length > 1 || ids[0] === CLIENT_SALE_ID) {
        throw new Error('simulated transport failure');
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schemaVersion: 1,
          results: [
            {
              index: 0,
              clientSaleId: secondId,
              status: 'accepted',
              idempotentReplay: false,
              sale: {
                id: 'server-sale-101',
                saleNumber: 101,
                clientSaleId: secondId,
                status: 'completed',
                serverCreatedAt: '2026-01-01T00:00:01.000Z',
              },
            },
          ],
          accepted: 1,
          rejected: 0,
        }),
      };
    };

    const result = await syncPendingSales({
      db,
      baseUrl: 'http://server.test',
      token: 'x'.repeat(43),
      fetchImpl,
    });

    expect(calls).toEqual([
      calls[0],
      [calls[0][0]],
      [calls[0][1]],
    ]);
    expect(result).toMatchObject({ attempted: 2, synced: 1, failed: 1 });
    expect((await getLocalSale(db, CLIENT_SALE_ID))?.sale.status).toBe('pending');
    expect((await getLocalSale(db, secondId))?.sale.status).toBe('synced');
  });

  it('uploads once and records the server sale number', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();

    const first = await uploadLocalSale(uploadOptions(db, server), CLIENT_SALE_ID);
    expect(first.status).toBe('synced');
    expect(server.count).toBe(1);
    expect(server.requests[0].clientSaleId).toBe(CLIENT_SALE_ID);
    expect(server.requests[0].taxRate).toBe('0.1');
    expect(server.requests[0].shiftId).toBe(SHIFT_ID);
    expect(server.employeeSessionHeaders[0]).toBe(EMPLOYEE_SESSION_TOKEN);

    const detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('synced');
    expect(detail?.sale.serverSaleNumber).toBe(100);
    expect(detail?.sale.serverSaleId).toBe('server-sale-100');
    expect(detail?.sale.attemptCount).toBe(1);
    expect(detail?.sale.lastError).toBeNull();
    expect(detail?.sale.total).toBe('11');

    const second = await uploadLocalSale(uploadOptions(db, server), CLIENT_SALE_ID);
    expect(second.status).toBe('synced');
    expect(server.requests).toHaveLength(1);
  });

  it('resolves a lost response by retrying the same idempotency key', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();
    server.lostResponses = 1;

    const first = await syncPendingSales(uploadOptions(db, server));
    expect(first.failed).toBe(1);
    expect(server.count).toBe(1);
    let detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('pending');
    expect(detail?.sale.attemptCount).toBe(1);
    expect(detail?.sale.lastErrorCode).toBe('NETWORK');

    const second = await syncPendingSales(uploadOptions(db, server));
    expect(second.synced).toBe(1);
    expect(server.count).toBe(1);
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1].clientSaleId).toBe(server.requests[0].clientSaleId);

    detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('synced');
    expect(detail?.sale.serverSaleNumber).toBe(100);
    expect(detail?.sale.attemptCount).toBe(2);
  });

  it('records a permanent server rejection without altering the receipt', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();
    server.rejection = {
      status: 409,
      code: 'PRICE_CHANGED',
      message: 'The catalog price changed.',
    };

    const result = await syncPendingSales(uploadOptions(db, server));
    expect(result.rejected).toBe(1);
    const detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('rejected');
    expect(detail?.sale.lastErrorCode).toBe('PRICE_CHANGED');
    expect(detail?.sale.total).toBe('11');
    expect(detail?.sale.serverSaleId).toBeNull();
    expect(await listPendingLocalSales(db)).toHaveLength(0);

    const retry = await syncPendingSales(uploadOptions(db, server));
    expect(retry.attempted).toBe(0);
    expect(server.requests).toHaveLength(1);
  });

  it('keeps a pre-shift receipt locally for review instead of retrying forever', async () => {
    const { db } = testDb();
    const detail = await makeSale(db);
    await db.write(async () => {
      await detail.sale.update((record) => {
        record.shiftId = null;
        record.employeeSessionToken = null;
      });
    });
    const server = new FakeSaleServer();

    const result = await syncPendingSales(uploadOptions(db, server));
    expect(result.rejected).toBe(1);
    expect(server.requests).toHaveLength(0);
    const stored = await getLocalSale(db, CLIENT_SALE_ID);
    expect(stored?.sale.status).toBe('rejected');
    expect(stored?.sale.lastErrorCode).toBe('LEGACY_SALE');
    expect(stored?.sale.total).toBe('11');
  });

  it('records an idempotency conflict as needing review and creates no new sale', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();
    server.conflictIds.add(CLIENT_SALE_ID);

    const result = await syncPendingSales(uploadOptions(db, server));
    expect(result.conflict).toBe(1);
    const detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('conflict');
    expect(detail?.sale.lastErrorCode).toBe('IDEMPOTENCY_CONFLICT');
    expect(server.count).toBe(0);
  });

  it('keeps a network failure pending, then succeeds on retry', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();
    server.networkFailures = 1;

    const first = await syncPendingSales(uploadOptions(db, server));
    expect(first.failed).toBe(1);
    expect((await getLocalSale(db, CLIENT_SALE_ID))?.sale.status).toBe('pending');

    const second = await syncPendingSales(uploadOptions(db, server));
    expect(second.synced).toBe(1);
    expect((await getLocalSale(db, CLIENT_SALE_ID))?.sale.status).toBe('synced');
  });

  it('keeps an unauthorized sale pending for re-enrollment', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();
    server.unauthorized = true;

    const result = await syncPendingSales(uploadOptions(db, server));
    expect(result.failed).toBe(1);
    const detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('pending');
    expect(detail?.sale.lastErrorCode).toBe('UNAUTHORIZED');

    await expect(
      uploadLocalSale(uploadOptions(db, server), CLIENT_SALE_ID),
    ).rejects.toBeInstanceOf(SyncUnauthorizedError);
  });

  it('sends the same client key for a duplicate delivery and accepts the replay', async () => {
    const server = new FakeSaleServer();
    const input = saleInput();
    const first = await submitSale({
      baseUrl: 'http://server.test',
      token: 'x'.repeat(43),
      employeeSessionToken: EMPLOYEE_SESSION_TOKEN,
      input,
      fetchImpl: server.fetchImpl,
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.sale.saleNumber).toBe(100);

    const second = await submitSale({
      baseUrl: 'http://server.test',
      token: 'x'.repeat(43),
      employeeSessionToken: EMPLOYEE_SESSION_TOKEN,
      input,
      fetchImpl: server.fetchImpl,
    });
    expect(second.idempotentReplay).toBe(true);
    expect(second.sale.saleNumber).toBe(100);
    expect(server.count).toBe(1);
  });

  it('maps same key with different payload to an idempotency conflict', async () => {
    const server = new FakeSaleServer();
    const firstInput = saleInput();
    await submitSale({
      baseUrl: 'http://server.test',
      token: 'x'.repeat(43),
      employeeSessionToken: EMPLOYEE_SESSION_TOKEN,
      input: firstInput,
      fetchImpl: server.fetchImpl,
    });

    const changedInput = saleInput({
      lines: [{ variantId: firstInput.lines[0].variantId, quantity: '2', unitPrice: '10' }],
    });
    await expect(
      submitSale({
        baseUrl: 'http://server.test',
        token: 'x'.repeat(43),
        employeeSessionToken: EMPLOYEE_SESSION_TOKEN,
        input: changedInput,
        fetchImpl: server.fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(server.count).toBe(1);
  });

  it('treats a server configuration change as a permanent rejection', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();
    server.rejection = {
      status: 409,
      code: 'CHECKOUT_SETTINGS_CHANGED',
      message: 'Checkout settings changed.',
    };
    await syncPendingSales(uploadOptions(db, server));
    const detail = await getLocalSale(db, CLIENT_SALE_ID);
    expect(detail?.sale.status).toBe('rejected');
    expect(detail?.sale.lastErrorCode).toBe('CHECKOUT_SETTINGS_CHANGED');
    expect(detail?.sale.taxRate).toBe('0.1');
  });
});

describe('SALE-01 disconnect protection', () => {
  it('refuses to clear local data while a sale is not confirmed', async () => {
    const { db } = testDb();
    await makeSale(db);
    await expect(resetLocalState(db)).rejects.toThrow(/waiting to upload/i);
    expect(await localSaleCount(db)).toBe(1);
    expect((await getLocalSale(db, CLIENT_SALE_ID))?.sale.status).toBe('pending');
  });

  it('refuses to clear a rejected or conflicted sale', async () => {
    const { db } = testDb();
    const detail = await makeSale(db);
    await db.write(async () => {
      await detail.sale.update((record) => {
        record.status = 'rejected';
      });
    });
    await expect(resetLocalState(db)).rejects.toThrow(/waiting to upload/i);
    expect(await localSaleCount(db)).toBe(1);
  });

  it('clears receipts only after they are synced', async () => {
    const { db } = testDb();
    await makeSale(db);
    const server = new FakeSaleServer();
    await syncPendingSales(uploadOptions(db, server));
    expect((await getLocalSale(db, CLIENT_SALE_ID))?.sale.status).toBe('synced');

    await resetLocalState(db);
    expect(await localSaleCount(db)).toBe(0);
    expect(await listLocalSales(db)).toHaveLength(0);
  });
});

describe('SALE-01 client-side validations and comparisons', () => {
  it('keeps exact decimal comparison semantics', () => {
    expect(compareMoney('1.10', '1.1')).toBe(0);
    expect(compareMoney('0.01', '0.010')).toBe(0);
    expect(compareMoney('0.02', '0.019')).toBe(1);
  });

  it('reports upload rejection fields for UI review', () => {
    const error = new SaleUploadRejectedError(409, 'INVALID_SALE', 'bad', {
      quantity: 'must be positive',
    });
    expect(error.fields.quantity).toBe('must be positive');
    expect(error.code).toBe('INVALID_SALE');
  });
});
