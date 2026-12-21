/**
 * Receipt printing: ESC/POS bytes sent to a network receipt printer (port 9100).
 * ESC/POS is understood by almost every thermal receipt printer (Epson, Xprinter, Star in
 * ESC/POS mode, ...). Text is printed in the printer's default code page, so characters
 * outside plain ASCII are replaced by "?".
 * ponytail: network printers only; Bluetooth/USB and image (Arabic) receipts once the
 * printer model is known.
 */
import NativePosDevice from '../../specs/NativePosDevice';
import type { LocalSaleDetail } from '../sales/local';
import { formatConfiguredMoney, formatTimestamp } from '../sales/format';

export type PrinterWidth = 32 | 48; // characters per line: 58 mm / 80 mm paper

export interface ReceiptData {
  storeName: string;
  receiptNumber: string;
  saleDate: string;
  cashierName: string;
  items: Array<{ name: string; quantity: string; unitPrice: string; total: string }>;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  tenders: Array<{ type: string; amount: string }>;
  change: string;
  currencyCode: string;
  reprint: boolean;
}

const TENDER_NAMES: Record<string, string> = {
  cash: 'Cash',
  check: 'Check',
  external_terminal: 'Card',
};

/** Builds printable receipt data from the immutable local sale snapshot. */
export function generateReceiptData(
  detail: LocalSaleDetail,
  cashierName: string,
  reprint: boolean,
): ReceiptData {
  const { sale } = detail;
  const money = (value: string) => formatConfiguredMoney(value, sale.currencyScale);
  return {
    storeName: sale.storeName,
    receiptNumber: sale.serverSaleNumber ? `#${sale.serverSaleNumber}` : sale.clientSaleId.slice(0, 8),
    saleDate: formatTimestamp(sale.clientCreatedAt),
    cashierName,
    items: detail.lines.map((line) => ({
      name: line.variantName ? `${line.productName} ${line.variantName}` : line.productName,
      quantity: line.quantity,
      unitPrice: money(line.unitPrice),
      total: money(line.lineTotal),
    })),
    subtotal: money(sale.subtotal),
    discountTotal: money(sale.discountTotal),
    taxTotal: money(sale.taxTotal),
    total: money(sale.total),
    tenders: detail.tenders.map((t) => ({ type: TENDER_NAMES[t.tenderType] ?? t.tenderType, amount: money(t.amount) })),
    change: money(sale.changeTotal),
    currencyCode: sale.currencyCode,
    reprint,
  };
}

const ESC = 0x1b;
const GS = 0x1d;
const INIT = [ESC, 0x40];
const LEFT = [ESC, 0x61, 0];
const CENTER = [ESC, 0x61, 1];
const BOLD_ON = [ESC, 0x45, 1];
const BOLD_OFF = [ESC, 0x45, 0];
const FEED_AND_CUT = [ESC, 0x64, 4, GS, 0x56, 0x42, 0];

// Unusual spaces (dates use U+202F) become plain spaces; other non-ASCII prints as "?".
const ascii = (text: string) =>
  [...text.replace(/[^\S\n]/g, ' ')].map((c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 63));
/** Left text and right-aligned amount on one line; long names wrap above the amount. */
function row(left: string, right: string, width: number): string {
  const room = width - right.length - 1;
  if (left.length <= room) return left + ' '.repeat(width - left.length - right.length) + right;
  return left.slice(0, width) + '\n' + row(left.slice(width), right, width);
}

/** The exact bytes a receipt printer receives. */
export function receiptBytes(data: ReceiptData, width: PrinterWidth): number[] {
  const out: number[] = [...INIT, ...CENTER, ...BOLD_ON];
  const text = (s: string) => out.push(...ascii(s + '\n'));
  text(data.storeName);
  out.push(...BOLD_OFF);
  if (data.reprint) text('*** COPY ***');
  text(`Receipt ${data.receiptNumber}`);
  text(data.saleDate);
  text(`Served by ${data.cashierName}`);
  out.push(...LEFT);
  const rule = '-'.repeat(width);
  text(rule);
  for (const item of data.items) {
    text(row(`${item.quantity} x ${item.name}`, item.total, width));
  }
  text(rule);
  text(row('Subtotal', data.subtotal, width));
  if (Number(data.discountTotal) !== 0) text(row('Discounts', `-${data.discountTotal}`, width));
  text(row('Tax', data.taxTotal, width));
  out.push(...BOLD_ON);
  text(row(`TOTAL ${data.currencyCode}`, data.total, width));
  out.push(...BOLD_OFF);
  for (const tender of data.tenders) text(row(tender.type, tender.amount, width));
  if (Number(data.change) !== 0) text(row('Change', data.change, width));
  out.push(...CENTER);
  text('');
  text('Thank you!');
  out.push(...FEED_AND_CUT);
  return out;
}

/** "192.168.1.50" or "192.168.1.50:9100". */
export function parsePrinterAddress(value: string): { host: string; port: number } | null {
  const match = /^\s*([A-Za-z0-9.-]+)(?::(\d{1,5}))?\s*$/.exec(value);
  if (!match) return null;
  const port = match[2] ? Number(match[2]) : 9100;
  return port > 0 && port < 65536 ? { host: match[1], port } : null;
}

export async function printReceipt(address: string, data: ReceiptData, width: PrinterWidth): Promise<void> {
  const target = parsePrinterAddress(address);
  if (!target) throw new Error('Enter the printer address, for example 192.168.1.50');
  if (!NativePosDevice) throw new Error('Printing is not available on this device.');
  await NativePosDevice.sendToPrinter(target.host, target.port, receiptBytes(data, width));
}
