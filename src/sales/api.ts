import {
  SyncNetworkError,
  SyncRequestError,
  SyncUnauthorizedError,
  normalizeBaseUrl,
} from '../sync/api';

import {
  parseCheckoutConfigResponse,
  parseSaleSubmission,
  SaleProtocolError,
  type CheckoutConfig,
  type SaleInput,
  type SaleSubmission,
} from './types';

/**
 * HTTP client for the two SALE-01 device endpoints.
 *
 * A sale upload is retried with the same `clientSaleId`; the server treats an exact
 * replay as success. Only an explicit validation/domain response becomes a permanent
 * rejection - network failures and 5xx responses stay retryable so a lost response
 * cannot turn a committed sale into a lost one.
 */

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface SaleFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type SaleFetchLike = (
  input: string,
  init?: SaleFetchInit,
) => Promise<FetchResponseLike>;

export class SaleUploadRejectedError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string>;

  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.name = 'SaleUploadRejectedError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function fetchImpl(options: SaleFetchLike | undefined): SaleFetchLike {
  const implementation =
    options ?? (globalThis.fetch as unknown as SaleFetchLike | undefined);
  if (typeof implementation !== 'function') {
    throw new SyncNetworkError('Fetch is not available on this device.');
  }
  return implementation;
}

function requestSignal(timeoutMs: number): { signal?: AbortSignal; clear: () => void } {
  if (typeof AbortController === 'undefined') {
    return { clear: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

function messageFrom(body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    return String((body as { error: unknown }).error);
  }
  return fallback;
}

function codeFrom(body: unknown): string | null {
  if (typeof body === 'object' && body !== null && 'code' in body) {
    const code = (body as { code: unknown }).code;
    return typeof code === 'string' && code.length > 0 ? code : null;
  }
  return null;
}

function fieldsFrom(body: unknown): Record<string, string> {
  if (typeof body !== 'object' || body === null || !('fields' in body)) {
    return {};
  }
  const fields = (body as { fields: unknown }).fields;
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === 'string') {
      result[key] = value;
    }
  }
  return result;
}

async function readJson(response: FetchResponseLike): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new SaleProtocolError('The server returned an unreadable response.');
  }
}

export interface FetchCheckoutConfigOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: SaleFetchLike;
  timeoutMs?: number;
}

export async function fetchCheckoutConfig(
  options: FetchCheckoutConfigOptions,
): Promise<Omit<CheckoutConfig, 'fetchedAt'>> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const request = requestSignal(options.timeoutMs ?? 15000);
  let response: FetchResponseLike;
  try {
    response = await fetchImpl(options.fetchImpl)(
      `${baseUrl}/api/sync/checkout-config`,
      {
        method: 'GET',
        headers: {
          Authorization: ['Bearer', options.token].join(' '),
          Accept: 'application/json',
        },
        signal: request.signal,
      },
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SyncNetworkError('The checkout configuration request timed out.');
    }
    throw new SyncNetworkError('The checkout configuration could not be loaded.');
  } finally {
    request.clear();
  }

  if (response.status === 401 || response.status === 403) {
    throw new SyncUnauthorizedError();
  }
  const body = await readJson(response);
  if (!response.ok) {
    throw new SyncRequestError(
      response.status,
      messageFrom(body, `Checkout configuration failed with HTTP ${response.status}.`),
    );
  }
  return parseCheckoutConfigResponse(body);
}

export interface SubmitSaleOptions {
  baseUrl: string;
  token: string;
  /** The exact employee session that committed this receipt, not the current user. */
  employeeSessionToken: string;
  input: SaleInput;
  fetchImpl?: SaleFetchLike;
  timeoutMs?: number;
}

export async function submitSale(options: SubmitSaleOptions): Promise<SaleSubmission> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const request = requestSignal(options.timeoutMs ?? 20000);
  let response: FetchResponseLike;
  try {
    response = await fetchImpl(options.fetchImpl)(`${baseUrl}/api/sync/sales`, {
      method: 'POST',
      headers: {
        Authorization: ['Bearer', options.token].join(' '),
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Employee-Session': options.employeeSessionToken,
      },
      body: JSON.stringify(options.input),
      signal: request.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SyncNetworkError('The sale upload timed out; it will be retried.');
    }
    throw new SyncNetworkError('The sale could not be uploaded; it is saved on this terminal.');
  } finally {
    request.clear();
  }

  if (response.status === 401 || response.status === 403) {
    throw new SyncUnauthorizedError();
  }

  const body = await readJson(response);
  if (!response.ok) {
    const code = codeFrom(body);
    const permanent =
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 401 &&
      response.status !== 403 &&
      response.status !== 408 &&
      response.status !== 429;
    if (permanent) {
      throw new SaleUploadRejectedError(
        response.status,
        code ?? `HTTP_${response.status}`,
        messageFrom(body, `The server rejected this sale (HTTP ${response.status}).`),
        fieldsFrom(body),
      );
    }
    throw new SyncRequestError(
      response.status,
      messageFrom(body, `Sale upload failed with HTTP ${response.status}.`),
    );
  }

  const submission = parseSaleSubmission(body);
  if (submission.sale.clientSaleId !== options.input.clientSaleId) {
    throw new SaleProtocolError('The server returned a different client sale id.');
  }
  return submission;
}

export interface SubmitSaleBatchItem {
  employeeSessionToken: string;
  input: SaleInput;
}

export interface SaleBatchResult {
  index: number;
  clientSaleId?: string;
  status: 'accepted' | 'rejected';
  idempotentReplay?: boolean;
  sale?: SaleSubmission['sale'];
  code?: string;
  error?: string;
  fields?: Record<string, string>;
}

export interface SaleBatchSubmission {
  schemaVersion: number;
  results: SaleBatchResult[];
  accepted: number;
  rejected: number;
}

export async function submitSaleBatch(
  options: Omit<SubmitSaleOptions, 'employeeSessionToken' | 'input'> & {
    items: SubmitSaleBatchItem[];
    timeoutMs?: number;
  },
): Promise<SaleBatchSubmission> {
  if (options.items.length < 1 || options.items.length > 50) {
    throw new SaleProtocolError('A sync batch must contain between 1 and 50 sales.');
  }

  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const request = requestSignal(options.timeoutMs ?? 30000);
  let response: FetchResponseLike;
  try {
    response = await fetchImpl(options.fetchImpl)(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        Authorization: ['Bearer', options.token].join(' '),
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sales: options.items.map((item) => ({
          employeeSessionToken: item.employeeSessionToken,
          sale: item.input,
        })),
      }),
      signal: request.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SyncNetworkError('The sync request timed out; sales will be retried.');
    }
    throw new SyncNetworkError('The sync request failed; sales remain on this terminal.');
  } finally {
    request.clear();
  }

  if (response.status === 401 || response.status === 403) {
    throw new SyncUnauthorizedError();
  }
  const body = await readJson(response);
  if (!response.ok && response.status !== 207) {
    throw new SyncRequestError(
      response.status,
      messageFrom(body, `Sync failed with HTTP ${response.status}.`),
    );
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !Array.isArray((body as { results?: unknown }).results)
  ) {
    throw new SaleProtocolError('The server returned an invalid sync batch.');
  }
  return body as SaleBatchSubmission;
}
