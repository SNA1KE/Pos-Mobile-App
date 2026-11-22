import { compareMoney, normalizeDecimal } from './money';

/**
 * Wire/domain types for SALE-01 on the terminal.
 *
 * Everything here is validated before it is persisted or used for money math. The
 * server is authoritative for catalog prices and current checkout configuration; the
 * terminal sends the configuration it actually used so the server can reject a stale
 * offline sale instead of committing a different receipt.
 */

export type TenderType = 'cash' | 'check' | 'external_terminal';

export interface CheckoutSettings {
  storeId: string;
  currencyCode: string;
  currencyScale: number;
  taxRate: string;
  taxInclusive: boolean;
  taxRounding: 'half_up';
  updatedAt: string;
}

export interface Employee {
  id: string;
  email: string;
  role: string;
  displayName: string | null;
}

export interface CheckoutConfig {
  storeId: string;
  storeName: string;
  settings: CheckoutSettings | null;
  employees: Employee[];
  /** Local clock when this snapshot was fetched; not sent back as authority. */
  fetchedAt: number;
}

export interface SaleLineInput {
  variantId: string;
  quantity: string;
  unitPrice: string;
}

export interface SaleTenderInput {
  tenderType: TenderType;
  amount: string;
  reference: string | null;
  externalResult: string | null;
}

export interface SaleInput {
  clientSaleId: string;
  clientCreatedAt: string;
  employeeUserId: string;
  shiftId: string;
  currencyCode: string;
  currencyScale: number;
  taxRate: string;
  taxInclusive: boolean;
  taxRounding: 'half_up';
  lines: SaleLineInput[];
  tenders: SaleTenderInput[];
}

export interface ConfirmedSale {
  id: string;
  saleNumber: number;
  clientSaleId: string;
  status: 'completed';
  serverCreatedAt: string;
}

export interface SaleSubmission {
  sale: ConfirmedSale;
  idempotentReplay: boolean;
}

export class SaleProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaleProtocolError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SaleProtocolError(`${field} must be a non-empty string`);
  }
  return value;
}

function requireIso(value: unknown, field: string): string {
  const text = requireString(value, field);
  if (!Number.isFinite(Date.parse(text))) {
    throw new SaleProtocolError(`${field} must be an ISO timestamp`);
  }
  return text;
}

function parseTaxRate(value: unknown): string {
  const raw = requireString(value, 'taxRate').trim();
  if (!/^\d(?:\.\d{1,6})?$/.test(raw)) {
    throw new SaleProtocolError('taxRate must be a decimal fraction with at most 6 places');
  }
  let normalized: string;
  try {
    normalized = normalizeDecimal(raw);
  } catch {
    throw new SaleProtocolError('taxRate must be a valid decimal fraction');
  }
  if (compareMoney(normalized, '1') > 0) {
    throw new SaleProtocolError('taxRate must be between 0 and 1');
  }
  return normalized;
}

function parseCurrencyScale(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 4) {
    throw new SaleProtocolError('currencyScale must be an integer between 0 and 4');
  }
  return value as number;
}

function parseSettings(value: unknown): CheckoutSettings {
  if (!isRecord(value)) {
    throw new SaleProtocolError('config.settings must be an object or null');
  }
  const currencyCode = requireString(value.currencyCode, 'currencyCode').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currencyCode)) {
    throw new SaleProtocolError('currencyCode must be a three-letter ISO code');
  }
  if (value.taxRounding !== 'half_up') {
    throw new SaleProtocolError('Only half_up tax rounding is supported');
  }
  if (typeof value.taxInclusive !== 'boolean') {
    throw new SaleProtocolError('taxInclusive must be a boolean');
  }
  return {
    storeId: requireString(value.storeId, 'settings.storeId'),
    currencyCode,
    currencyScale: parseCurrencyScale(value.currencyScale),
    taxRate: parseTaxRate(value.taxRate),
    taxInclusive: value.taxInclusive,
    taxRounding: 'half_up',
    updatedAt: requireIso(value.updatedAt, 'settings.updatedAt'),
  };
}

function parseEmployees(value: unknown): Employee[] {
  if (!Array.isArray(value)) {
    throw new SaleProtocolError('config.employees must be an array');
  }
  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new SaleProtocolError(`config.employees[${index}] must be an object`);
    }
    return {
      id: requireString(entry.id, `config.employees[${index}].id`),
      email: requireString(entry.email, `config.employees[${index}].email`),
      role: requireString(entry.role, `config.employees[${index}].role`),
      displayName:
        typeof entry.displayName === 'string' && entry.displayName.trim().length > 0
          ? entry.displayName
          : null,
    };
  });
}

/** Validates a `GET /api/sync/checkout-config` response before persisting it. */
export function parseCheckoutConfigResponse(body: unknown): Omit<CheckoutConfig, 'fetchedAt'> {
  if (!isRecord(body) || !isRecord(body.config)) {
    throw new SaleProtocolError('Checkout config response must contain config');
  }
  const config = body.config;
  return {
    storeId: requireString(config.storeId, 'config.storeId'),
    storeName: requireString(config.storeName, 'config.storeName'),
    settings: config.settings === null ? null : parseSettings(config.settings),
    employees: parseEmployees(config.employees),
  };
}

/** Parses a locally cached JSON snapshot; a corrupt cache is treated as unavailable. */
export function parseStoredCheckoutConfig(value: string): CheckoutConfig | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  try {
    if (!isRecord(parsed) || typeof parsed.fetchedAt !== 'number') {
      return null;
    }
    const config = parseCheckoutConfigResponse({ config: parsed });
    return { ...config, fetchedAt: parsed.fetchedAt };
  } catch {
    return null;
  }
}

export function parseSaleSubmission(body: unknown): SaleSubmission {
  if (!isRecord(body) || !isRecord(body.sale)) {
    throw new SaleProtocolError('Sale response must contain a sale');
  }
  const sale = body.sale;
  const saleNumber = sale.saleNumber;
  if (!Number.isSafeInteger(saleNumber) || (saleNumber as number) < 1) {
    throw new SaleProtocolError('sale.saleNumber must be a positive integer');
  }
  if (sale.status !== 'completed') {
    throw new SaleProtocolError('sale.status must be completed');
  }
  return {
    sale: {
      id: requireString(sale.id, 'sale.id'),
      saleNumber: saleNumber as number,
      clientSaleId: requireString(sale.clientSaleId, 'sale.clientSaleId'),
      status: 'completed',
      serverCreatedAt: requireIso(sale.serverCreatedAt, 'sale.serverCreatedAt'),
    },
    idempotentReplay: body.idempotentReplay === true,
  };
}

export function configIsReady(config: CheckoutConfig | null): config is CheckoutConfig & {
  settings: CheckoutSettings;
} {
  return config !== null && config.settings !== null && config.employees.length > 0;
}
