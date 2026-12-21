import { parsePrinterAddress, receiptBytes, type ReceiptData } from '../src/printer/printer';

const data: ReceiptData = {
  storeName: 'Main Café',
  receiptNumber: '#12',
  saleDate: '21 Dec 2026, 2:00\u202fPM',
  cashierName: 'Ana',
  items: [
    { name: 'Coffee', quantity: '2', unitPrice: '3.000', total: '6.000' },
    { name: 'A very long product name that must wrap', quantity: '1', unitPrice: '10.000', total: '10.000' },
  ],
  subtotal: '16.000',
  discountTotal: '0.000',
  taxTotal: '1.600',
  total: '17.600',
  tenders: [{ type: 'Cash', amount: '20.000' }],
  change: '2.400',
  currencyCode: 'USD',
  reprint: false,
};

const text = (bytes: number[]) => String.fromCharCode(...bytes.filter((b) => b === 10 || (b >= 32 && b < 127)));

test('receipt starts with printer reset, ends with feed and cut, and fits the paper', () => {
  const bytes = receiptBytes(data, 32);
  expect(bytes.slice(0, 2)).toEqual([0x1b, 0x40]);
  expect(bytes.slice(-7)).toEqual([0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0]);
  const lines = text(bytes).split('\n');
  for (const line of lines) expect(line.replace(/^[@Ea]+/, '').length).toBeLessThanOrEqual(32);
  const body = text(bytes);
  expect(body).toContain('Main Caf?'); // non-ASCII never reaches the printer as garbage
  expect(body).toContain('2:00 PM'); // the narrow space in dates must not print as "?"
  expect(body).toContain('2 x Coffee                 6.000');
  expect(body).toContain('Change                     2.400');
  expect(body).not.toContain('Discounts');
  expect(body).not.toContain('COPY');
  expect(text(receiptBytes({ ...data, reprint: true }, 48))).toContain('*** COPY ***');
});

test('printer address', () => {
  expect(parsePrinterAddress('192.168.1.50')).toEqual({ host: '192.168.1.50', port: 9100 });
  expect(parsePrinterAddress(' 10.0.0.7:9101 ')).toEqual({ host: '10.0.0.7', port: 9101 });
  expect(parsePrinterAddress('http://x')).toBeNull();
  expect(parsePrinterAddress('1.2.3.4:70000')).toBeNull();
});
