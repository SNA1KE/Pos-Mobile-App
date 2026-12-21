import { Q } from '@nozbe/watermelondb';
import type { Database } from '@nozbe/watermelondb';

import {
  LocalSale,
  LocalSaleLine,
  LocalSaleTender,
  RemoteSale,
  type LocalSaleStatus,
} from '../db/models';

import {
  calculateLine,
  calculateTotals,
  compareMoney,
  normalizeDecimal,
  sumMoney,
  subtractMoney,
  type SaleLineCalculation,
  type SaleTotals,
} from './money';
import type {
  CheckoutConfig,
  CheckoutSettings,
  Employee,
  SaleInput,
  SaleTenderInput,
  TenderType,
} from './types';

/**
 * Offline sale commit and read model.
 *
 * The sale, its receipt lines and its tenders are written in one WatermelonDB
 * transaction. No network call is made here. Once committed, receipt fields are
 * immutable; only delivery metadata (status/server ids/error) changes later.
 */

const MONEY_PATTERN = /^\d{1,15}(?:\.\d{1,6})?$/;
const QUANTITY_PATTERN = /^\d{1,15}(?:\.\d{1,12})?$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SaleValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'SaleValidationError';
    this.field = field;
  }
}

export interface DraftLine {
  productId: string;
  variantId: string;
  sku: string;
  productName: string;
  variantName: string;
  description: string | null;
  unitPrice: string;
  quantity: string;
}

export interface DraftTender extends SaleTenderInput {}

export interface PreparedLine extends DraftLine {
  lineNumber: number;
  calculation: SaleLineCalculation;
}

export interface PreparedSale {
  lines: PreparedLine[];
  totals: SaleTotals;
}

export interface LocalSaleDetail {
  sale: LocalSale;
  lines: LocalSaleLine[];
  tenders: LocalSaleTender[];
}

export interface CreateLocalSaleInput {
  config: CheckoutConfig;
  employee: Employee;
  /** Open shift that this receipt belongs to. Required on every new sale. */
  shiftId: string;
  /** Online employee session that recorded the receipt. Required on every new sale. */
  employeeSessionId: string;
  employeeSessionToken: string;
  lines: DraftLine[];
  tenders: DraftTender[];
  clientSaleId?: string;
  createdAt?: number;
}

export function normalizeMoneyInput(raw: string): string | null {
  const text = raw.trim();
  if (!MONEY_PATTERN.test(text)) {
    return null;
  }
  try {
    return normalizeDecimal(text);
  } catch {
    return null;
  }
}

export function normalizeQuantityInput(raw: string): string | null {
  const text = raw.trim();
  if (!QUANTITY_PATTERN.test(text)) {
    return null;
  }
  try {
    const normalized = normalizeDecimal(text);
    return normalized === '0' ? null : normalized;
  } catch {
    return null;
  }
}

const QUANTITY_SCALE = 12;
const QUANTITY_FACTOR = 10n ** BigInt(QUANTITY_SCALE);

function quantityToUnits(raw: string): bigint {
  const match = /^(\d{1,15})(?:\.(\d{0,12}))?$/.exec(raw.trim());
  if (!match) {
    throw new SaleValidationError('quantity', 'Quantity must be an exact decimal.');
  }
  const fraction = (match[2] ?? '').padEnd(QUANTITY_SCALE, '0');
  return BigInt(match[1]) * QUANTITY_FACTOR + BigInt(fraction || '0');
}

function unitsToQuantity(units: bigint): string {
  const whole = units / QUANTITY_FACTOR;
  const fraction = (units % QUANTITY_FACTOR).toString().padStart(QUANTITY_SCALE, '0');
  const trimmed = fraction.replace(/0+$/, '');
  const text = trimmed.length > 0 ? `${whole}.${trimmed}` : whole.toString();
  if (!QUANTITY_PATTERN.test(text)) {
    throw new SaleValidationError('quantity', 'Quantity is too large.');
  }
  return normalizeDecimal(text);
}

/** Adds a whole-number unit step without using floating point. */
export function addQuantityWhole(raw: string, whole: number): string {
  if (!Number.isSafeInteger(whole) || whole < 1) {
    throw new SaleValidationError('quantity', 'Quantity step must be a positive integer.');
  }
  return unitsToQuantity(quantityToUnits(raw) + BigInt(whole) * QUANTITY_FACTOR);
}

function requireSettings(config: CheckoutConfig): CheckoutSettings {
  if (!config.settings) {
    throw new SaleValidationError(
      'settings',
      'Checkout is not configured. Ask an owner to configure currency and tax in the web admin.',
    );
  }
  return config.settings;
}

function requireEmployee(config: CheckoutConfig, employee: Employee): Employee {
  const found = config.employees.find((entry) => entry.id === employee.id);
  if (!found) {
    throw new SaleValidationError(
      'employee',
      'The selected employee is not in the current active employee list. Refresh and try again.',
    );
  }
  return found;
}

function prepareLines(config: CheckoutConfig, lines: DraftLine[]): PreparedSale {
  const settings = requireSettings(config);
  if (lines.length < 1 || lines.length > 200) {
    throw new SaleValidationError('lines', 'A sale requires between 1 and 200 lines.');
  }

  const seen = new Set<string>();
  const prepared = lines.map((line, index) => {
    if (seen.has(line.variantId)) {
      throw new SaleValidationError('lines', 'Each variant may appear only once.');
    }
    seen.add(line.variantId);
    if (!line.productId || !line.variantId || !line.sku || !line.productName) {
      throw new SaleValidationError('lines', 'A cart line is missing product information.');
    }
    const unitPrice = normalizeMoneyInput(line.unitPrice);
    if (unitPrice === null) {
      throw new SaleValidationError('lines', 'A cart line has an invalid unit price.');
    }
    const quantity = normalizeQuantityInput(line.quantity);
    if (quantity === null) {
      throw new SaleValidationError(
        `lines.${index}.quantity`,
        'Quantity must be a positive exact decimal.',
      );
    }
    return {
      ...line,
      lineNumber: index + 1,
      unitPrice,
      quantity,
      calculation: calculateLine({
        unitPrice,
        quantity,
        currencyScale: settings.currencyScale,
        taxRate: settings.taxRate,
        taxInclusive: settings.taxInclusive,
      }),
    };
  });

  return {
    lines: prepared,
    totals: calculateTotals(
      prepared.map((line) => line.calculation),
      settings.currencyScale,
    ),
  };
}

/** Exact preview used by the cart. No local or server state is written. */
export function previewSale(config: CheckoutConfig, lines: DraftLine[]): PreparedSale {
  return prepareLines(config, lines);
}

function normalizeTenders(
  tenders: DraftTender[],
  settings: CheckoutSettings,
  total: string,
): { tenders: SaleTenderInput[]; tendersTotal: string; changeTotal: string } {
  if (tenders.length < 1 || tenders.length > 20) {
    throw new SaleValidationError('tenders', 'A sale requires between 1 and 20 tenders.');
  }

  const normalized = tenders.map((tender, index) => {
    if (
      tender.tenderType !== 'cash' &&
      tender.tenderType !== 'check' &&
      tender.tenderType !== 'external_terminal'
    ) {
      throw new SaleValidationError(
        `tenders.${index}.tenderType`,
        'Choose cash, check or external terminal.',
      );
    }
    const amount = normalizeMoneyInput(tender.amount);
    if (amount === null || amount === '0') {
      throw new SaleValidationError(
        `tenders.${index}.amount`,
        'Tender amount must be greater than zero.',
      );
    }
    const reference = tender.reference?.trim() || null;
    const externalResult = tender.externalResult?.trim() || null;
    if (reference !== null && reference.length > 200) {
      throw new SaleValidationError(
        `tenders.${index}.reference`,
        'Reference must be at most 200 characters.',
      );
    }
    if (externalResult !== null && externalResult.length > 2000) {
      throw new SaleValidationError(
        `tenders.${index}.externalResult`,
        'External terminal result must be at most 2000 characters.',
      );
    }
    if (tender.tenderType === 'check' && reference === null) {
      throw new SaleValidationError(
        `tenders.${index}.reference`,
        'A check number or reference is required.',
      );
    }
    if (
      tender.tenderType === 'external_terminal' &&
      reference === null &&
      externalResult === null
    ) {
      throw new SaleValidationError(
        `tenders.${index}.reference`,
        'Record the external terminal reference or result.',
      );
    }
    return {
      tenderType: tender.tenderType,
      amount,
      reference,
      externalResult,
    } satisfies SaleTenderInput;
  });

  const tendersTotal = sumMoney(
    normalized.map((tender) => tender.amount),
    settings.currencyScale,
  );
  if (compareMoney(tendersTotal, total) < 0) {
    throw new SaleValidationError('tenders', 'Tenders do not cover the sale total.');
  }
  const changeTotal = subtractMoney(tendersTotal, total, settings.currencyScale);
  if (compareMoney(changeTotal, '0') > 0) {
    const cash = sumMoney(
      normalized
        .filter((tender) => tender.tenderType === 'cash')
        .map((tender) => tender.amount),
      settings.currencyScale,
    );
    if (compareMoney(cash, changeTotal) < 0) {
      throw new SaleValidationError(
        'tenders',
        'Only cash tenders can produce change; reduce non-cash amounts.',
      );
    }
  }
  return { tenders: normalized, tendersTotal, changeTotal };
}

export function createClientSaleId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    const value = character === 'x' ? random : (random % 4) + 8;
    return value.toString(16);
  });
}

export async function createLocalSale(
  db: Database,
  input: CreateLocalSaleInput,
): Promise<LocalSaleDetail> {
  const settings = requireSettings(input.config);
  if (input.config.storeId !== settings.storeId) {
    throw new SaleValidationError('settings', 'Checkout settings belong to another store.');
  }
  const employee = requireEmployee(input.config, input.employee);
  if (!UUID_PATTERN.test(input.shiftId)) {
    throw new SaleValidationError('shiftId', 'Open a shift before taking a sale.');
  }
  if (!UUID_PATTERN.test(input.employeeSessionId)) {
    throw new SaleValidationError('employeeSession', 'Sign in again before taking a sale.');
  }
  if (input.employeeSessionToken.trim().length < 20) {
    throw new SaleValidationError('employeeSession', 'Sign in again before taking a sale.');
  }
  const employeeSessionToken = input.employeeSessionToken.trim();
  const prepared = prepareLines(input.config, input.lines);
  const normalizedTenders = normalizeTenders(input.tenders, settings, prepared.totals.total);
  const clientSaleId = input.clientSaleId ?? createClientSaleId();
  if (!UUID_PATTERN.test(clientSaleId)) {
    throw new SaleValidationError('clientSaleId', 'Client sale id must be a UUID.');
  }
  const createdAt = input.createdAt ?? Date.now();

  return db.write(async () => {
    const sales = db.get<LocalSale>('local_sales');
    const duplicate = await sales
      .query(Q.where('client_sale_id', clientSaleId))
      .fetchCount();
    if (duplicate > 0) {
      throw new SaleValidationError('clientSaleId', 'This client sale id is already in use.');
    }

    const sale = await sales.create((record) => {
      record.clientSaleId = clientSaleId;
      record.storeId = input.config.storeId;
      record.storeName = input.config.storeName;
      record.employeeUserId = employee.id;
      record.employeeEmail = employee.email;
      record.employeeSessionId = input.employeeSessionId;
      record.employeeSessionToken = employeeSessionToken;
      record.shiftId = input.shiftId;
      record.status = 'pending';
      record.currencyCode = settings.currencyCode;
      record.currencyScale = settings.currencyScale;
      record.taxRate = settings.taxRate;
      record.taxInclusive = settings.taxInclusive;
      record.taxRounding = 'half_up';
      record.subtotal = prepared.totals.subtotal;
      record.discountTotal = prepared.totals.discountTotal;
      record.taxTotal = prepared.totals.taxTotal;
      record.total = prepared.totals.total;
      record.tendersTotal = normalizedTenders.tendersTotal;
      record.changeTotal = normalizedTenders.changeTotal;
      record.clientCreatedAt = createdAt;
      record.serverSaleId = null;
      record.serverSaleNumber = null;
      record.serverCreatedAt = null;
      record.attemptCount = 0;
      record.lastError = null;
      record.lastErrorCode = null;
      record.syncedAt = null;
    });

    const lineCollection = db.get<LocalSaleLine>('local_sale_lines');
    const createdLines: LocalSaleLine[] = [];
    for (const line of prepared.lines) {
      createdLines.push(
        await lineCollection.create((record) => {
          record.saleClientSaleId = clientSaleId;
          record.lineNumber = line.lineNumber;
          record.productId = line.productId;
          record.variantId = line.variantId;
          record.sku = line.sku;
          record.productName = line.productName;
          record.variantName = line.variantName;
          record.description = line.description;
          record.quantity = line.quantity;
          record.unitPrice = line.unitPrice;
          record.discount = line.calculation.discount;
          record.subtotal = line.calculation.subtotal;
          record.taxRate = settings.taxRate;
          record.taxAmount = line.calculation.tax;
          record.lineTotal = line.calculation.total;
        }),
      );
    }

    const tenderCollection = db.get<LocalSaleTender>('local_sale_tenders');
    const createdTenders: LocalSaleTender[] = [];
    for (const tender of normalizedTenders.tenders) {
      createdTenders.push(
        await tenderCollection.create((record) => {
          record.saleClientSaleId = clientSaleId;
          record.tenderType = tender.tenderType;
          record.amount = tender.amount;
          record.reference = tender.reference;
          record.externalResult = tender.externalResult;
          record.createdAt = createdAt;
        }),
      );
    }

    return { sale, lines: createdLines, tenders: createdTenders };
  });
}

export async function getLocalSale(
  db: Database,
  clientSaleId: string,
): Promise<LocalSaleDetail | null> {
  const sales = await db
    .get<LocalSale>('local_sales')
    .query(Q.where('client_sale_id', clientSaleId))
    .fetch();
  const sale = sales[0];
  if (!sale) {
    return null;
  }
  const [lines, tenders] = await Promise.all([
    db
      .get<LocalSaleLine>('local_sale_lines')
      .query(Q.where('sale_client_sale_id', clientSaleId), Q.sortBy('line_number', Q.asc))
      .fetch(),
    db
      .get<LocalSaleTender>('local_sale_tenders')
      .query(Q.where('sale_client_sale_id', clientSaleId), Q.sortBy('created_at', Q.asc))
      .fetch(),
  ]);
  return { sale, lines, tenders };
}

export async function listLocalSales(db: Database, limit = 100): Promise<LocalSale[]> {
  return db
    .get<LocalSale>('local_sales')
    .query(Q.sortBy('client_created_at', Q.desc), Q.take(limit))
    .fetch();
}

export async function listPendingLocalSales(db: Database): Promise<LocalSale[]> {
  return db
    .get<LocalSale>('local_sales')
    .query(Q.where('status', 'pending'), Q.sortBy('client_created_at', Q.asc))
    .fetch();
}

export async function listRemoteSales(db: Database, limit = 100): Promise<RemoteSale[]> {
  return db
    .get<RemoteSale>('remote_sales')
    .query(Q.sortBy('server_created_at', Q.desc))
    .fetch()
    .then((rows) => rows.slice(0, limit));
}

export async function countPendingLocalSales(db: Database): Promise<number> {
  return db
    .get<LocalSale>('local_sales')
    .query(Q.where('status', 'pending'))
    .fetchCount();
}

export function toSaleInput(detail: LocalSaleDetail): SaleInput {
  const { sale, lines, tenders } = detail;
  if (!sale.shiftId) {
    throw new SaleValidationError(
      'shiftId',
      'This receipt predates shift tracking and cannot be uploaded. Review it on the terminal.',
    );
  }
  return {
    clientSaleId: sale.clientSaleId,
    clientCreatedAt: new Date(sale.clientCreatedAt).toISOString(),
    employeeUserId: sale.employeeUserId,
    shiftId: sale.shiftId,
    currencyCode: sale.currencyCode,
    currencyScale: sale.currencyScale,
    taxRate: sale.taxRate,
    taxInclusive: sale.taxInclusive,
    taxRounding: 'half_up',
    lines: lines.map((line) => ({
      variantId: line.variantId,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
    })),
    tenders: tenders.map((tender) => ({
      tenderType: tender.tenderType as TenderType,
      amount: tender.amount,
      reference: tender.reference,
      externalResult: tender.externalResult,
    })),
  };
}

/** Status text only; it never changes a receipt's financial fields. */
export function localSaleStatusLabel(status: LocalSaleStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending upload';
    case 'synced':
      return 'Synced';
    case 'rejected':
      return 'Rejected by server';
    case 'conflict':
      return 'Needs review';
  }
}
