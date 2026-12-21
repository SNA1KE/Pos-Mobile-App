import type { SaleFetchLike } from '../sales/api';
import { normalizeBaseUrl, SyncNetworkError } from '../sync/api';

import { parseOfflinePass, type OfflinePass } from './offline';
import {
  parseEmployeeSession,
  parseShift,
  type OpsEmployeeSession,
  type OpsShift,
} from './types';

/**
 * Online employee and shift endpoints.
 *
 * PIN login is online; it also returns an offline pass (ops/offline.ts) so the employee
 * can sign in here later without internet. Closing a drawer requires the server because
 * expected cash and variance are authoritative there. Between those calls, sales remain fully
 * offline and carry the employee-session token that was issued online.
 */

export class OpsUnauthorizedError extends Error {
  constructor(message = 'Employee authentication failed.') {
    super(message);
    this.name = 'OpsUnauthorizedError';
  }
}

export class OpsRequestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = 'OpsRequestError';
    this.status = status;
    this.code = code;
  }
}

interface OpsOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: SaleFetchLike;
  timeoutMs?: number;
}

interface RequestOptions extends OpsOptions {
  method: 'GET' | 'POST';
  path: string;
  employeeToken?: string;
  body?: unknown;
}

function responseMessage(body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    return String((body as { error: unknown }).error);
  }
  return fallback;
}

function responseCode(body: unknown): string | null {
  if (typeof body === 'object' && body !== null && 'code' in body) {
    const code = (body as { code: unknown }).code;
    return typeof code === 'string' && code.length > 0 ? code : null;
  }
  return null;
}

async function request(options: RequestOptions): Promise<unknown> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl =
    options.fetchImpl ?? (globalThis.fetch as unknown as SaleFetchLike | undefined);
  if (typeof fetchImpl !== 'function') {
    throw new SyncNetworkError('Fetch is not available on this device.');
  }

  const controller =
    typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = controller
    ? setTimeout(() => controller.abort(), options.timeoutMs ?? 15000)
    : null;

  let response;
  try {
    response = await fetchImpl(`${baseUrl}${options.path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/json',
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.employeeToken
          ? { 'X-Employee-Session': options.employeeToken }
          : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller?.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SyncNetworkError('The request timed out. Check the connection and try again.');
    }
    throw new SyncNetworkError('The server could not be reached.');
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OpsRequestError(response.status, 'The server returned an unreadable response.');
  }

  if (response.status === 401 || response.status === 403) {
    throw new OpsUnauthorizedError(
      responseMessage(body, 'The employee session is not valid. Sign in again.'),
    );
  }
  if (!response.ok) {
    throw new OpsRequestError(
      response.status,
      responseMessage(body, `Request failed with HTTP ${response.status}.`),
      responseCode(body),
    );
  }
  return body;
}

export interface LoginEmployeeOptions extends OpsOptions {
  employeeUserId: string;
  pin: string;
}

export async function loginEmployeeWithPass(
  options: LoginEmployeeOptions,
): Promise<{ session: OpsEmployeeSession; offlinePass: OfflinePass | null }> {
  const body = await request({
    ...options,
    method: 'POST',
    path: '/api/sync/employees/login',
    body: { employeeUserId: options.employeeUserId, pin: options.pin },
  });
  const session = parseEmployeeSession(body);
  return { session, offlinePass: parseOfflinePass(body, session) };
}

export async function loginEmployee(options: LoginEmployeeOptions): Promise<OpsEmployeeSession> {
  return (await loginEmployeeWithPass(options)).session;
}

export async function logoutEmployee(
  options: OpsOptions & { employeeToken: string },
): Promise<void> {
  await request({
    ...options,
    method: 'POST',
    path: '/api/sync/employees/logout',
    employeeToken: options.employeeToken,
  });
}

export async function fetchCurrentShift(
  options: OpsOptions & { employeeToken: string },
): Promise<OpsShift | null> {
  const body = await request({
    ...options,
    method: 'GET',
    path: '/api/sync/shifts',
    employeeToken: options.employeeToken,
  });
  if (typeof body !== 'object' || body === null || !('shift' in body)) {
    throw new OpsRequestError(200, 'The shift response is malformed.');
  }
  const shift = (body as { shift: unknown }).shift;
  return shift === null ? null : parseShift(shift);
}

export async function openShift(
  options: OpsOptions & { employeeToken: string; openingFloat: string },
): Promise<OpsShift> {
  const body = await request({
    ...options,
    method: 'POST',
    path: '/api/sync/shifts',
    employeeToken: options.employeeToken,
    body: { openingFloat: options.openingFloat },
  });
  if (typeof body !== 'object' || body === null || !('shift' in body)) {
    throw new OpsRequestError(200, 'The shift response is malformed.');
  }
  return parseShift((body as { shift: unknown }).shift);
}

export async function closeShift(
  options: OpsOptions & {
    employeeToken: string;
    shiftId: string;
    countedCash: string;
    note: string | null;
  },
): Promise<OpsShift> {
  const body = await request({
    ...options,
    method: 'POST',
    path: `/api/sync/shifts/${encodeURIComponent(options.shiftId)}/close`,
    employeeToken: options.employeeToken,
    body: { countedCash: options.countedCash, note: options.note },
  });
  if (typeof body !== 'object' || body === null || !('shift' in body)) {
    throw new OpsRequestError(200, 'The shift response is malformed.');
  }
  return parseShift((body as { shift: unknown }).shift);
}
