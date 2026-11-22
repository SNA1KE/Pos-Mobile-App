/**
 * Exact decimal money helpers for SALE-01.
 *
 * This file is deliberately dependency-free and mirrored in the mobile app (with
 * the same tests) so the offline receipt and the server commit use identical
 * arithmetic. Values are decimal strings; authoritative calculations never pass
 * through a JavaScript number.
 *
 * Rounding is HALF-UP to the configured currency scale. The scale and tax rate are
 * store configuration, not constants: currencies with 0, 2, 3 or 4 minor units are
 * supported without assuming two decimals.
 */

export const MAX_MONEY_INTEGER_DIGITS = 15;
export const MAX_MONEY_FRACTION_DIGITS = 12;
export const MAX_CURRENCY_SCALE = 4;
export const MAX_QUANTITY_INTEGER_DIGITS = 15;
export const MAX_QUANTITY_FRACTION_DIGITS = 12;
export const SUPPORTED_TAX_ROUNDING = "half_up" as const;
export type TaxRounding = typeof SUPPORTED_TAX_ROUNDING;

export interface SaleLineCalculation {
  /** Quantity multiplied by unit price, rounded to the currency scale. */
  gross: string;
  discount: string;
  /** Net amount before tax. */
  subtotal: string;
  tax: string;
  /** Amount payable for the line. */
  total: string;
}

export interface SaleTotals {
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
}

const DECIMAL_PATTERN = /^(\d+)(?:\.(\d+))?$/;

interface ParsedDecimal {
  /** Signed scaled integer. */
  units: bigint;
  scale: number;
}

function parseDecimal(raw: string, options: { allowNegative?: boolean } = {}): ParsedDecimal {
  if (typeof raw !== "string") {
    throw new Error("Decimal value must be a string");
  }
  const trimmed = raw.trim();
  const negative = trimmed.startsWith("-");
  if (negative && !options.allowNegative) {
    throw new Error("Decimal value must not be negative");
  }
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const match = DECIMAL_PATTERN.exec(unsigned);
  if (!match) {
    throw new Error(`Invalid decimal value: ${raw}`);
  }
  const integer = match[1] ?? "0";
  const fraction = match[2] ?? "";
  const digits = `${integer}${fraction}`;
  const magnitude = BigInt(digits === "" ? "0" : digits);
  return {
    units: negative ? -magnitude : magnitude,
    scale: fraction.length,
  };
}

function pow10(exponent: number): bigint {
  return BigInt(10) ** BigInt(exponent);
}

function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= BigInt(0)) {
    throw new Error("Invalid decimal denominator");
  }
  const negative = numerator < BigInt(0);
  const magnitude = negative ? -numerator : numerator;
  const quotient = magnitude / denominator;
  const remainder = magnitude % denominator;
  const rounded = remainder * BigInt(2) >= denominator ? quotient + BigInt(1) : quotient;
  return negative ? -rounded : rounded;
}

function formatScaled(units: bigint, scale: number): string {
  const negative = units < BigInt(0);
  const digits = (negative ? -units : units).toString().padStart(scale + 1, "0");
  const integer = digits.slice(0, digits.length - scale) || "0";
  const fraction = scale === 0 ? "" : digits.slice(digits.length - scale);
  const normalizedFraction = fraction.replace(/0+$/, "");
  const unsigned = normalizedFraction === "" ? integer : `${integer}.${normalizedFraction}`;
  const zero = /^0(?:\.0*)?$/.test(unsigned);
  return negative && !zero ? `-${unsigned}` : unsigned;
}

/** Normalizes an unsigned exact decimal string without rounding. */
export function normalizeDecimal(raw: string, maxInteger = MAX_MONEY_INTEGER_DIGITS): string {
  const parsed = parseDecimal(raw);
  const formatted = formatScaled(parsed.units, parsed.scale);
  const [integer] = formatted.split(".");
  if ((integer ?? "").length > maxInteger) {
    throw new Error("Decimal value is too large");
  }
  return formatted;
}

export function isNonNegativeDecimal(raw: string, maxInteger = MAX_MONEY_INTEGER_DIGITS): boolean {
  try {
    normalizeDecimal(raw, maxInteger);
    return true;
  } catch {
    return false;
  }
}

/** Quantizes to `scale` fractional digits using HALF-UP. */
export function roundToScale(raw: string, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > MAX_CURRENCY_SCALE) {
    throw new Error("Currency scale must be between 0 and 4");
  }
  const parsed = parseDecimal(raw, { allowNegative: true });
  const numerator = parsed.units * pow10(scale);
  const denominator = pow10(parsed.scale);
  return formatScaled(roundHalfUp(numerator, denominator), scale);
}

/** Adds exact decimals and quantizes the result to `scale`. */
export function addMoney(a: string, b: string, scale: number): string {
  const left = parseDecimal(a, { allowNegative: true });
  const right = parseDecimal(b, { allowNegative: true });
  const common = Math.max(left.scale, right.scale);
  const units =
    left.units * pow10(common - left.scale) + right.units * pow10(common - right.scale);
  return roundToScale(formatScaled(units, common), scale);
}

/** Subtracts `b` from `a` and quantizes to `scale`. */
export function subtractMoney(a: string, b: string, scale: number): string {
  const right = parseDecimal(b, { allowNegative: true });
  return addMoney(a, formatScaled(-right.units, right.scale), scale);
}

export function multiplyMoney(unitPrice: string, quantity: string, scale: number): string {
  const price = parseDecimal(unitPrice);
  const qty = parseDecimal(quantity);
  const numerator = price.units * qty.units * pow10(scale);
  const denominator = pow10(price.scale + qty.scale);
  return formatScaled(roundHalfUp(numerator, denominator), scale);
}

/** -1, 0 or 1 with exact decimal comparison. */
export function compareMoney(a: string, b: string): number {
  const left = parseDecimal(a, { allowNegative: true });
  const right = parseDecimal(b, { allowNegative: true });
  const common = Math.max(left.scale, right.scale);
  const leftUnits = left.units * pow10(common - left.scale);
  const rightUnits = right.units * pow10(common - right.scale);
  return leftUnits < rightUnits ? -1 : leftUnits > rightUnits ? 1 : 0;
}

export function sumMoney(values: string[], scale: number): string {
  return values.reduce((total, value) => addMoney(total, value, scale), roundToScale("0", scale));
}

/**
 * Calculates one line from the store's tax configuration.
 *
 * Exclusive tax: tax is added to the rounded gross.
 * Inclusive tax: the rounded gross already contains tax; tax is extracted with
 * `gross * rate / (1 + rate)` and the subtotal is the remainder.
 */
export function calculateLine(input: {
  unitPrice: string;
  quantity: string;
  discount?: string;
  currencyScale: number;
  taxRate: string;
  taxInclusive: boolean;
}): SaleLineCalculation {
  const scale = input.currencyScale;
  const gross = multiplyMoney(input.unitPrice, input.quantity, scale);
  const discount = roundToScale(input.discount ?? "0", scale);
  if (compareMoney(discount, gross) > 0) {
    throw new Error("Line discount cannot exceed the line amount");
  }
  const net = subtractMoney(gross, discount, scale);
  const rate = parseDecimal(input.taxRate);
  const netParsed = parseDecimal(net);

  let tax: string;
  let total: string;
  let subtotal: string;

  if (input.taxInclusive) {
    const numerator = netParsed.units * rate.units * pow10(scale);
    const denominator = pow10(netParsed.scale) * (pow10(rate.scale) + rate.units);
    tax = formatScaled(roundHalfUp(numerator, denominator), scale);
    total = net;
    subtotal = subtractMoney(net, tax, scale);
  } else {
    const numerator = netParsed.units * rate.units * pow10(scale);
    const denominator = pow10(netParsed.scale + rate.scale);
    tax = formatScaled(roundHalfUp(numerator, denominator), scale);
    subtotal = net;
    total = addMoney(net, tax, scale);
  }

  return { gross, discount, subtotal, tax, total };
}

export function calculateTotals(lines: SaleLineCalculation[], scale: number): SaleTotals {
  return {
    subtotal: sumMoney(lines.map((line) => line.subtotal), scale),
    discountTotal: sumMoney(lines.map((line) => line.discount), scale),
    taxTotal: sumMoney(lines.map((line) => line.tax), scale),
    total: sumMoney(lines.map((line) => line.total), scale),
  };
}

/** Display helper: pads/truncates only for presentation, never for arithmetic. */
export function formatMoney(raw: string, scale: number, currencyCode: string): string {
  const rounded = roundToScale(raw, scale);
  const [integer, fraction = ""] = rounded.split(".");
  return `${currencyCode} ${integer}.${fraction.padEnd(scale, "0")}`;
}
