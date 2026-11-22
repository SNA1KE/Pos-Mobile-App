import type { SaleFetchLike } from '../src/sales/api';
import type {
  CheckoutConfig,
  CheckoutSettings,
  Employee,
  SaleInput,
  SaleTenderInput,
} from '../src/sales/types';

export const STORE_ID = '11111111-1111-4111-8111-111111111111';
export const PRODUCT_ID = '22222222-2222-4222-8222-222222222222';
export const VARIANT_ID = '33333333-3333-4333-8333-333333333333';
export const EMPLOYEE_ID = '44444444-4444-4444-8444-444444444444';
export const CLIENT_SALE_ID = '55555555-5555-4555-8555-555555555555';
export const SHIFT_ID = '66666666-6666-4666-8666-666666666666';
export const EMPLOYEE_SESSION_ID = '77777777-7777-4777-8777-777777777777';
export const EMPLOYEE_SESSION_TOKEN = 'employee-session-token-0123456789';

export function settings(overrides: Partial<CheckoutSettings> = {}): CheckoutSettings {
  return {
    storeId: STORE_ID,
    currencyCode: 'USD',
    currencyScale: 2,
    taxRate: '0.1',
    taxInclusive: false,
    taxRounding: 'half_up',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function employee(): Employee {
  return {
    id: EMPLOYEE_ID,
    email: 'owner@example.test',
    role: 'owner',
    displayName: 'Owner',
  };
}

export function checkoutConfig(overrides: Partial<CheckoutConfig> = {}): CheckoutConfig {
  return {
    storeId: STORE_ID,
    storeName: 'Test Store',
    settings: settings(),
    employees: [employee()],
    fetchedAt: Date.parse('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

export function saleLine(
  overrides: Partial<{
    productId: string;
    variantId: string;
    sku: string;
    productName: string;
    variantName: string;
    description: string | null;
    unitPrice: string;
    quantity: string;
  }> = {},
) {
  return {
    productId: PRODUCT_ID,
    variantId: VARIANT_ID,
    sku: 'SKU-1',
    productName: 'Coffee',
    variantName: 'Regular',
    description: 'House coffee',
    unitPrice: '10',
    quantity: '1',
    ...overrides,
  };
}

export function cashTender(amount: string): SaleTenderInput[] {
  return [{ tenderType: 'cash', amount, reference: null, externalResult: null }];
}

export function saleInput(overrides: Partial<SaleInput> = {}): SaleInput {
  return {
    clientSaleId: CLIENT_SALE_ID,
    clientCreatedAt: '2026-01-01T00:00:00.000Z',
    employeeUserId: EMPLOYEE_ID,
    shiftId: SHIFT_ID,
    currencyCode: 'USD',
    currencyScale: 2,
    taxRate: '0.1',
    taxInclusive: false,
    taxRounding: 'half_up',
    lines: [{ variantId: VARIANT_ID, quantity: '1', unitPrice: '10' }],
    tenders: cashTender('11'),
    ...overrides,
  };
}

interface StoredSale {
  input: SaleInput;
  id: string;
  saleNumber: number;
  serverCreatedAt: string;
}

export interface Rejection {
  status: number;
  code: string;
  message: string;
  fields?: Record<string, string>;
}

/**
 * In-memory server implementing the idempotency behavior the terminal depends on.
 * It records the exact request and can lose the response after committing, or fail
 * before committing, so tests can distinguish retryable failures from permanent ones.
 */
export class FakeSaleServer {
  readonly sales = new Map<string, StoredSale>();
  readonly requests: SaleInput[] = [];
  readonly urls: string[] = [];
  readonly employeeSessionHeaders: Array<string | undefined> = [];

  networkFailures = 0;
  lostResponses = 0;
  unauthorized = false;
  rejection: Rejection | null = null;
  conflictIds = new Set<string>();
  private nextNumber = 100;

  get count(): number {
    return this.sales.size;
  }

  fetchImpl: SaleFetchLike = async (input, init) => {
    this.urls.push(input);
    this.employeeSessionHeaders.push(init?.headers?.['X-Employee-Session']);
    if (this.networkFailures > 0) {
      this.networkFailures -= 1;
      throw new Error('simulated network failure');
    }
    if (this.unauthorized) {
      return {
        ok: false,
        status: 401,
        json: async () => ({ error: 'Device token rejected' }),
      };
    }

    const body = JSON.parse(init?.body ?? '{}') as SaleInput;
    this.requests.push(body);

    if (this.rejection) {
      const rejection = this.rejection;
      this.rejection = null;
      return {
        ok: false,
        status: rejection.status,
        json: async () => ({
          error: rejection.message,
          code: rejection.code,
          fields: rejection.fields ?? {},
        }),
      };
    }

    const existing = this.sales.get(body.clientSaleId);
    if (this.conflictIds.has(body.clientSaleId) || (existing && JSON.stringify(existing.input) !== JSON.stringify(body))) {
      return {
        ok: false,
        status: 409,
        json: async () => ({
          error: 'client sale id already used with a different payload',
          code: 'IDEMPOTENCY_CONFLICT',
        }),
      };
    }

    if (existing) {
      if (this.lostResponses > 0) {
        this.lostResponses -= 1;
        throw new Error('simulated lost replay response');
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sale: {
            id: existing.id,
            saleNumber: existing.saleNumber,
            clientSaleId: existing.input.clientSaleId,
            status: 'completed',
            serverCreatedAt: existing.serverCreatedAt,
          },
          idempotentReplay: true,
        }),
      };
    }

    const stored: StoredSale = {
      input: body,
      id: `server-sale-${this.nextNumber}`,
      saleNumber: this.nextNumber,
      serverCreatedAt: '2026-01-01T00:00:01.000Z',
    };
    this.nextNumber += 1;
    this.sales.set(body.clientSaleId, stored);

    if (this.lostResponses > 0) {
      this.lostResponses -= 1;
      throw new Error('simulated lost response');
    }

    return {
      ok: true,
      status: 201,
      json: async () => ({
        sale: {
          id: stored.id,
          saleNumber: stored.saleNumber,
          clientSaleId: stored.input.clientSaleId,
          status: 'completed',
          serverCreatedAt: stored.serverCreatedAt,
        },
        idempotentReplay: false,
      }),
    };
  };
}

export function configFetch(
  config: Omit<CheckoutConfig, 'fetchedAt'>,
  options: { status?: number; body?: unknown } = {},
): SaleFetchLike & { calls: number } {
  const fetch = (async () => {
    fetch.calls += 1;
    const status = options.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () =>
        options.body ?? {
          config,
        },
    };
  }) as unknown as SaleFetchLike & { calls: number };
  fetch.calls = 0;
  return fetch;
}
