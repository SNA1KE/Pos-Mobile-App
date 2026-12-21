import {
  CatalogProtocolError,
  parseCatalogPage,
  type CatalogPage,
} from './types';

/**
 * Thin HTTP client for the catalog pull endpoint. `fetchImpl` is injected so tests can
 * simulate pagination, repeated delivery, timeouts and an interrupted connection
 * without a server or an emulator.
 */

export class SyncUnauthorizedError extends Error {
  constructor(
    message = 'This device is not authorized. Ask an owner to enroll it again.',
  ) {
    super(message);
    this.name = 'SyncUnauthorizedError';
  }
}

export class SyncRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'SyncRequestError';
    this.status = status;
  }
}

export class SyncNetworkError extends Error {
  constructor(message = 'The server could not be reached.') {
    super(message);
    this.name = 'SyncNetworkError';
  }
}

export interface FetchEventsPageOptions {
  baseUrl: string;
  token: string;
  cursor: string | number;
  limit?: number;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export async function fetchEventsPage(
  options: FetchEventsPageOptions,
): Promise<CatalogPage> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const limit = options.limit ?? 200;
  const url = `${baseUrl}/api/sync/events?cursor=${options.cursor}&limit=${limit}`;
  const fetchImpl =
    options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  if (typeof fetchImpl !== 'function') {
    throw new SyncNetworkError('Fetch is not available on this device.');
  }

  const controller =
    typeof AbortController === 'undefined' ? null : new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;

  let response: FetchResponseLike;
  try {
    response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/json',
      },
      signal: controller?.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SyncNetworkError('The sync request timed out.');
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new SyncNetworkError(
      detail
        ? `The server could not be reached: ${detail}`
        : 'The server could not be reached.',
    );
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }

  if (response.status === 401 || response.status === 403) {
    throw new SyncUnauthorizedError();
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SyncRequestError(
      response.status,
      'The server returned an unreadable response.',
    );
  }

  if (!response.ok) {
    const message =
      typeof body === 'object' && body !== null && 'error' in body
        ? String((body as { error: unknown }).error)
        : `Sync failed with HTTP ${response.status}.`;
    throw new SyncRequestError(response.status, message);
  }

  return parseCatalogPage(body);
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<FetchResponseLike>;

export interface FetchCatalogPageOptions {
  baseUrl: string;
  token: string;
  cursor: string | number;
  limit?: number;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

declare const __DEV__: boolean;

/** Trims whitespace/slashes and rejects a non-HTTP(S) base URL early. */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(trimmed)) {
    throw new CatalogProtocolError(
      'Server URL must start with http:// or https://',
    );
  }
  // Release builds must not use insecure remote HTTP. Local development endpoints
  // (localhost / 127.0.0.1 / 10.0.2.2) remain allowed for emulator testing.
  if (!__DEV__) {
    const isHttp = /^http:\/\//i.test(trimmed);
    const isLocal = /\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:|\/|$)/i.test(
      trimmed,
    );
    if (isHttp && !isLocal) {
      throw new CatalogProtocolError(
        'Release builds require an HTTPS backend URL.',
      );
    }
  }
  return trimmed;
}

export async function fetchCatalogPage(
  options: FetchCatalogPageOptions,
): Promise<CatalogPage> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const limit = options.limit ?? 200;
  const url = `${baseUrl}/api/sync/catalog?cursor=${options.cursor}&limit=${limit}`;
  const fetchImpl =
    options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  if (typeof fetchImpl !== 'function') {
    throw new SyncNetworkError('Fetch is not available on this device.');
  }

  const controller =
    typeof AbortController === 'undefined' ? null : new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;

  let response: FetchResponseLike;
  try {
    response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/json',
      },
      signal: controller?.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SyncNetworkError('The sync request timed out.');
    }
    // Preserve the underlying cause for diagnostics without leaking secrets.
    const detail = error instanceof Error ? error.message : String(error);
    throw new SyncNetworkError(
      detail
        ? `The server could not be reached: ${detail}`
        : 'The server could not be reached.',
    );
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }

  if (response.status === 401 || response.status === 403) {
    throw new SyncUnauthorizedError();
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SyncRequestError(
      response.status,
      'The server returned an unreadable response.',
    );
  }

  if (!response.ok) {
    const message =
      typeof body === 'object' && body !== null && 'error' in body
        ? String((body as { error: unknown }).error)
        : `Sync failed with HTTP ${response.status}.`;
    throw new SyncRequestError(response.status, message);
  }

  return parseCatalogPage(body);
}

export interface InventorySnapshotResponse {
  schemaVersion: number;
  snapshotId: string;
  storeId: string;
  cursorWatermark: string;
  balances: Array<{
    variantId: string;
    quantity: string;
    lowStockThreshold: string | null;
  }>;
}

export interface FetchInventorySnapshotOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export async function fetchInventorySnapshot(
  options: FetchInventorySnapshotOptions,
): Promise<InventorySnapshotResponse> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const url = `${baseUrl}/api/sync/inventory/snapshot`;
  const fetchImpl =
    options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  if (typeof fetchImpl !== 'function') {
    throw new SyncNetworkError('Fetch is not available on this device.');
  }

  const controller =
    typeof AbortController === 'undefined' ? null : new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;

  let response: FetchResponseLike;
  try {
    response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/json',
      },
      signal: controller?.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SyncNetworkError('The sync request timed out.');
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new SyncNetworkError(
      detail
        ? `The server could not be reached: ${detail}`
        : 'The server could not be reached.',
    );
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }

  if (response.status === 401 || response.status === 403) {
    throw new SyncUnauthorizedError();
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SyncRequestError(
      response.status,
      'The server returned an unreadable response.',
    );
  }

  if (!response.ok) {
    const message =
      typeof body === 'object' && body !== null && 'error' in body
        ? String((body as { error: unknown }).error)
        : `Sync failed with HTTP ${response.status}.`;
    throw new SyncRequestError(response.status, message);
  }

  // Validate
  if (typeof body !== 'object' || body === null) {
    throw new SyncRequestError(response.status, 'Invalid snapshot response.');
  }
  const b = body as Record<string, unknown>;
  if (b.schemaVersion !== 1) {
    throw new SyncRequestError(
      response.status,
      'Unsupported snapshot schema version.',
    );
  }
  if (typeof b.snapshotId !== 'string' || b.snapshotId.length === 0) {
    throw new SyncRequestError(response.status, 'Invalid snapshot ID.');
  }
  if (typeof b.storeId !== 'string' || b.storeId.length === 0) {
    throw new SyncRequestError(response.status, 'Invalid store ID.');
  }
  if (
    typeof b.cursorWatermark !== 'string' ||
    !/^\d+$/.test(b.cursorWatermark)
  ) {
    throw new SyncRequestError(response.status, 'Invalid cursor watermark.');
  }
  if (!Array.isArray(b.balances)) {
    throw new SyncRequestError(response.status, 'Invalid balances.');
  }
  for (const bal of b.balances) {
    if (typeof bal !== 'object' || bal === null) {
      throw new SyncRequestError(response.status, 'Invalid balance entry.');
    }
    const entry = bal as Record<string, unknown>;
    if (typeof entry.variantId !== 'string' || entry.variantId.length === 0) {
      throw new SyncRequestError(response.status, 'Invalid variant ID.');
    }
    if (
      typeof entry.quantity !== 'string' ||
      !/^\d+(\.\d+)?$/.test(entry.quantity)
    ) {
      throw new SyncRequestError(response.status, 'Invalid quantity.');
    }
    if (
      entry.lowStockThreshold !== null &&
      typeof entry.lowStockThreshold !== 'string'
    ) {
      throw new SyncRequestError(
        response.status,
        'Invalid low-stock threshold.',
      );
    }
  }

  return body as InventorySnapshotResponse;
}

/**
 * Asked after a refused sync: 'paused' means the business account is paused by the
 * platform (keep sales and wait); anything else is treated as a refused till. Never
 * throws: an unreachable server answers 'unknown'.
 */
export async function fetchDeviceStatus(options: {
  baseUrl: string;
  token: string;
  fetchImpl?: FetchLike;
}): Promise<'active' | 'paused' | 'unknown'> {
  const fetchImpl =
    options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  try {
    const response = await fetchImpl(
      `${normalizeBaseUrl(options.baseUrl)}/api/sync/device-status`,
      {
        headers: {
          Authorization: `Bearer ${options.token}`,
          Accept: 'application/json',
        },
      },
    );
    if (!response.ok) {
      return 'unknown';
    }
    const body = (await response.json()) as { status?: unknown };
    return body.status === 'paused' || body.status === 'active'
      ? body.status
      : 'unknown';
  } catch {
    return 'unknown';
  }
}
