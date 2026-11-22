/**
 * PRN-01: Receipt Printer Abstraction Layer
 *
 * Separates receipt generation from printer transport.
 * This module defines the JavaScript interface for receipt printing.
 * Native bridging (Kotlin) implements the actual printer transport.
 */

/** Receipt layout configuration. */
export type PrinterLayout = '58mm' | '80mm';

/** Printer connection status. */
export type PrinterStatus = 'disconnected' | 'connecting' | 'connected' | 'error' | 'out_of_paper';

/** Configurable printer settings. */
export type PrinterConfig = {
  layout: PrinterLayout;
  leftMargin?: number;
  rightMargin?: number;
  lineSpacing?: number;
  autoCut?: boolean;
};

/** Receipt data generated from a sale snapshot. */
export type ReceiptData = {
  storeName: string;
  storeAddress?: string;
  receiptNumber: string;
  saleDate: string;
  cashierName: string;
  items: PrinterItem[];
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  tenders: PrinterTender[];
  change: string;
  currencyCode: string;
};

/** A single item line in the receipt. */
export type PrinterItem = {
  name: string;
  sku: string;
  quantity: string;
  unitPrice: string;
  discount?: string;
  tax?: string;
  total: string;
};

/** A tender line in the receipt. */
export type PrinterTender = {
  type: string;
  amount: string;
  reference?: string;
  externalResult?: string;
};

/** Printer module event types. */
export type PrinterEvent =
  | { type: 'status_change'; status: PrinterStatus }
  | { type: 'error'; error: string }
  | { type: 'connected' }
  | { type: 'disconnected' };

/** Printer module API. */
export type PrinterModule = {
  connect: (config?: PrinterConfig) => Promise<void>;
  disconnect: () => Promise<void>;
  getStatus: () => Promise<PrinterStatus>;
  print: (receiptData: ReceiptData) => Promise<void>;
  on: (eventType: 'status_change' | 'error' | 'connected' | 'disconnected', handler: (event: PrinterEvent) => void) => void;
  configure: (config: PrinterConfig) => Promise<void>;
};

/** Generate receipt data from a local sale detail. */
export function generateReceiptData(
  detail: import('../sales/local').LocalSaleDetail,
  _config: PrinterConfig
): ReceiptData {
  const sale = detail.sale;
  const lines = detail.lines;
  const items: PrinterItem[] = [];
  const tenders: PrinterTender[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    items.push({
      name: line.productName,
      sku: line.sku,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discount: line.discount,
      tax: line.taxAmount,
      total: line.lineTotal,
    });
  }

  for (let i = 0; i < detail.tenders.length; i++) {
    const tender = detail.tenders[i];
    tenders.push({
      type: tender.tenderType,
      amount: tender.amount,
      reference: tender.reference ?? undefined,
      externalResult: tender.externalResult ?? undefined,
    });
  }

  const subtotal = sale.subtotal;
  const discountTotal = sale.discountTotal;
  const taxTotal = sale.taxTotal;
  const total = sale.total;
  const change = sale.changeTotal;

  return {
    storeName: sale.storeName,
    receiptNumber: sale.clientSaleId,
    saleDate: sale.clientCreatedAt ? String(sale.clientCreatedAt) : '',
    cashierName: sale.employeeEmail,
    items,
    subtotal,
    discountTotal,
    taxTotal,
    total,
    tenders,
    change,
    currencyCode: sale.currencyCode,
  };
};

/** Default printer configuration. */
export const defaultPrinterConfig: PrinterConfig = {
  layout: '58mm',
  leftMargin: 0,
  rightMargin: 0,
  lineSpacing: 30,
  autoCut: true,
};

/** Printer module placeholder.
 * Native code must provide an implementation that satisfies this interface.
 */
export const noopPrinterModule: PrinterModule = {
  connect: async (_config) => { console.log('Printer connect (noop)'); },
  disconnect: async () => { console.log('Printer disconnect (noop)'); },
  getStatus: async () => 'disconnected',
  print: async (_receiptData) => { console.log('Printer print (noop)'); },
  on: () => {},
  configure: async () => {},
};

/** Printer module implementation. */
export class PrinterModuleImpl implements PrinterModule {
  private eventListeners: Map<string, ((event: PrinterEvent) => void)[]> = new Map();
  private status: PrinterStatus = 'disconnected';
  private config: PrinterConfig = defaultPrinterConfig;

  on(eventType: string, handler: (event: PrinterEvent) => void): void {
    if (!this.eventListeners.has(eventType)) {
      this.eventListeners.set(eventType, []);
    }
    this.eventListeners.get(eventType)!.push(handler);
  }

  notify(event: PrinterEvent): void {
    const listeners = this.eventListeners.get(event.type);
    if (listeners) {
      listeners.forEach(function (handler) { handler(event); });
    }
  }

  async connect(printerConfig?: PrinterConfig): Promise<void> {
    this.config = printerConfig || this.config;
    this.status = 'connecting';
    this.notify({ type: 'connected' });
    await Promise.resolve();
    this.status = 'connected';
    this.notify({ type: 'status_change', status: 'connected' });
  }

  async disconnect(): Promise<void> {
    this.status = 'disconnected';
    this.notify({ type: 'disconnected' });
    await Promise.resolve();
  }

  async getStatus(): Promise<PrinterStatus> {
    return this.status;
  }

  async print(_receiptData: ReceiptData): Promise<void> {
    if (this.status !== 'connected') {
      throw new Error('Printer is not connected');
    }
    await Promise.resolve();
  }

  async configure(config: PrinterConfig): Promise<void> {
    this.config = config;
    await Promise.resolve();
  }
};