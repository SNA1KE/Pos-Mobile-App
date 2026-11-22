/** Display-only formatting. All values passed here are exact strings; no arithmetic. */
export function formatConfiguredMoney(value: string, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 4) {
    return value;
  }
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole = '0', fraction = ''] = unsigned.split('.');
  if (scale === 0) {
    return `${negative ? '-' : ''}${whole}`;
  }
  return `${negative ? '-' : ''}${whole}.${fraction.padEnd(scale, '0').slice(0, scale)}`;
}

export function formatCurrency(value: string, scale: number, code: string): string {
  return `${code} ${formatConfiguredMoney(value, scale)}`;
}

export function formatTimestamp(epochMs: number): string {
  return new Date(epochMs).toLocaleString();
}

/** Exact conversion of a 0..1 fraction string to a percentage, without floats. */
export function formatTaxRatePercent(rate: string): string {
  const [whole = '0', fraction = ''] = rate.split('.');
  const fraction6 = fraction.padEnd(6, '0').slice(0, 6);
  const scaled = BigInt(whole) * 1000000n + BigInt(fraction6 || '0');
  const percentWhole = scaled / 10000n;
  const percentFraction = (scaled % 10000n)
    .toString()
    .padStart(4, '0')
    .replace(/0+$/, '');
  return percentFraction.length > 0
    ? `${percentWhole}.${percentFraction}%`
    : `${percentWhole}%`;
}
