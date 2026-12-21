/**
 * Wire format for `GET /api/sync/catalog` (SYNC-01).
 *
 * The server sends complete product snapshots in outbox events. Positions are
 * decimal strings on the wire (they are bigint in PostgreSQL) and are converted to
 * JS-safe integers only after validation. `schemaVersion` must match exactly; a
 * future incompatible payload is rejected rather than mis-applied.
 */
export const SUPPORTED_SYNC_SCHEMA_VERSION = 1;

export class CatalogProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogProtocolError';
  }
}

export interface RemoteVariant {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  sellingPrice: string;
  cost: string | null;
  attributes: Record<string, string> | null;
  archivedAt: string | null;
}

export interface RemoteProduct {
  id: string;
  name: string;
  description: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  variants: RemoteVariant[];
}

export interface CatalogEvent {
  position: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  product?: RemoteProduct;
  payload?: Record<string, unknown>;
  createdAt: string;
}

/** Unified sync event (E2E-23B). Carries an opaque payload for any aggregate type. */
export interface SyncEventEnvelope {
  position: number;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CatalogPage {
  schemaVersion: number;
  cursor: string;
  hasMore: boolean;
  storeId: string;
  events: CatalogEvent[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new CatalogProtocolError(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new CatalogProtocolError(`${field} must be a string or null`);
  }
  return value;
}

function requireIsoTimestamp(value: unknown, field: string): string {
  const text = requireString(value, field);
  if (!Number.isFinite(Date.parse(text))) {
    throw new CatalogProtocolError(`${field} must be an ISO timestamp`);
  }
  return text;
}

function optionalIsoTimestamp(value: unknown, field: string): string | null {
  const text = optionalString(value, field);
  if (text !== null && !Number.isFinite(Date.parse(text))) {
    throw new CatalogProtocolError(`${field} must be an ISO timestamp or null`);
  }
  return text;
}

function parseAttributes(value: unknown, field: string): Record<string, string> | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!isRecord(value)) {
    throw new CatalogProtocolError(`${field} must be an object or null`);
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      throw new CatalogProtocolError(`${field}.${key} must be a string`);
    }
    result[key] = entry;
  }
  return result;
}

function parseVariant(value: unknown, index: number): RemoteVariant {
  if (!isRecord(value)) {
    throw new CatalogProtocolError(`events.variants[${index}] must be an object`);
  }
  return {
    id: requireString(value.id, `variant[${index}].id`),
    name: requireString(value.name, `variant[${index}].name`),
    sku: requireString(value.sku, `variant[${index}].sku`),
    barcode: optionalString(value.barcode, `variant[${index}].barcode`),
    sellingPrice: requireString(value.sellingPrice, `variant[${index}].sellingPrice`),
    cost: optionalString(value.cost, `variant[${index}].cost`),
    attributes: parseAttributes(value.attributes, `variant[${index}].attributes`),
    archivedAt: optionalIsoTimestamp(value.archivedAt, `variant[${index}].archivedAt`),
  };
}

function parseProduct(value: unknown): RemoteProduct {
  if (!isRecord(value)) {
    throw new CatalogProtocolError('event payload.product must be an object');
  }
  if (!Array.isArray(value.variants)) {
    throw new CatalogProtocolError('product.variants must be an array');
  }
  return {
    id: requireString(value.id, 'product.id'),
    name: requireString(value.name, 'product.name'),
    description: optionalString(value.description, 'product.description'),
    archivedAt: optionalIsoTimestamp(value.archivedAt, 'product.archivedAt'),
    createdAt: requireIsoTimestamp(value.createdAt, 'product.createdAt'),
    updatedAt: requireIsoTimestamp(value.updatedAt, 'product.updatedAt'),
    variants: value.variants.map(parseVariant),
  };
}

function parseEvent(value: unknown, index: number): CatalogEvent {
  if (!isRecord(value)) {
    throw new CatalogProtocolError(`events[${index}] must be an object`);
  }
  const positionText = requireString(value.position, `events[${index}].position`);
  if (!/^\d+$/.test(positionText)) {
    throw new CatalogProtocolError(`events[${index}].position must be a decimal integer`);
  }
  // Preserve decimal-string precision; do not convert to Number (loses precision
  // above 2^53). Validate as a non-negative integer string only.
  if (!/^[0-9]+$/.test(positionText)) {
    throw new CatalogProtocolError(`events[${index}].position must be a decimal integer`);
  }
  const position = positionText;
  if (!isRecord(value.payload)) {
    throw new CatalogProtocolError(`events[${index}].payload must be an object`);
  }
  const aggregateType = requireString(value.aggregateType, `events[${index}].aggregateType`);
  const supported = aggregateType === 'product' || aggregateType === 'sale' || aggregateType === 'inventory' || aggregateType === 'shift';
  if (!supported) {
    throw new CatalogProtocolError(`events[${index}] has unsupported aggregate type: ${aggregateType}`);
  }
  const event: CatalogEvent = {
    position,
    eventType: requireString(value.eventType, `events[${index}].eventType`),
    aggregateType,
    aggregateId: requireString(value.aggregateId, `events[${index}].aggregateId`),
    payload: value.payload,
    createdAt: requireIsoTimestamp(value.createdAt, `events[${index}].createdAt`),
  };
  if (aggregateType === 'product') {
    event.product = parseProduct(value.payload.product);
  }
  return event;
}

/**
 * Validates a decoded response before any local write happens. A malformed page is
 * rejected as a whole, so the cursor cannot advance past events that were not applied.
 */
export function parseCatalogPage(value: unknown): CatalogPage {
  if (!isRecord(value)) {
    throw new CatalogProtocolError('Sync response must be an object');
  }
  if (value.schemaVersion !== SUPPORTED_SYNC_SCHEMA_VERSION) {
    throw new CatalogProtocolError(
      `Unsupported catalog schema version: ${String(value.schemaVersion)}`,
    );
  }

  const cursorText = requireString(value.cursor, 'cursor');
  if (!/^\d+$/.test(cursorText)) {
    throw new CatalogProtocolError('cursor must be a decimal integer');
  }
  // Preserve decimal-string precision; validate as a non-negative integer string.
  if (!/^[0-9]+$/.test(cursorText)) {
    throw new CatalogProtocolError('cursor must be a decimal integer');
  }
  const cursor = cursorText;

  if (typeof value.hasMore !== 'boolean') {
    throw new CatalogProtocolError('hasMore must be a boolean');
  }
  if (!Array.isArray(value.events)) {
    throw new CatalogProtocolError('events must be an array');
  }

  const storeId = requireString(value.storeId, 'storeId');
  const events = value.events.map(parseEvent);

  let previous = '0';
  for (const event of events) {
    if (BigInt(event.position) <= BigInt(previous)) {
      throw new CatalogProtocolError('events must be strictly ordered by position');
    }
    previous = event.position;
  }

  if (events.length > 0 && cursor !== events[events.length - 1].position) {
    throw new CatalogProtocolError('cursor must equal the last delivered event position');
  }
  if (events.length === 0 && value.hasMore) {
    throw new CatalogProtocolError('an empty page cannot report hasMore');
  }

  return {
    schemaVersion: SUPPORTED_SYNC_SCHEMA_VERSION,
    cursor,
    hasMore: value.hasMore,
    storeId,
    events,
  };
}
