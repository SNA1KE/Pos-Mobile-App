/**
 * OPS-01 terminal state.
 *
 * An employee session is issued only by the online PIN endpoint. It is cached so a
 * terminal that loses connectivity can keep using the session it already proved
 * online. `offline` marks a sign-in made without internet with an offline pass (see
 * ops/offline.ts); such a session cannot close a drawer. The raw token is stored in the
 * app-private database (the same place as the device credential) so queued sales can
 * be uploaded with the exact session that recorded them.
 */

export interface OpsEmployeeSession {
  token: string;
  employeeSessionId: string;
  employeeUserId: string;
  email: string;
  displayName: string | null;
  role: string;
  storeId: string;
  deviceId: string;
  expiresAt: number;
  signedInAt: number;
  offline?: boolean;
}

export interface OpsShift {
  id: string;
  status: 'open' | 'closed';
  storeId: string;
  deviceId: string;
  employeeUserId: string;
  employeeEmail: string | null;
  employeeDisplayName: string | null;
  currencyCode: string;
  currencyScale: number;
  openingFloat: string;
  openedAt: string;
  closedAt: string | null;
  cashTendersTotal: string;
  changeTotal: string;
  expectedCash: string;
  closingCountedCash: string | null;
  variance: string | null;
  saleCount: number;
  closedByEmail: string | null;
  closingNote: string | null;
}

export interface OpsState {
  employeeSession: OpsEmployeeSession | null;
  shift: OpsShift | null;
}

export const EMPTY_OPS_STATE: OpsState = { employeeSession: null, shift: null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function nonEmpty(value: unknown, field: string): string {
  const result = text(value);
  if (result === null) {
    throw new Error(`Ops response is missing ${field}.`);
  }
  return result;
}

function isoText(value: unknown, field: string): string {
  const result = nonEmpty(value, field);
  if (!Number.isFinite(Date.parse(result))) {
    throw new Error(`Ops response has an invalid ${field}.`);
  }
  return result;
}

function money(value: unknown, field: string): string {
  const result = nonEmpty(value, field);
  if (!/^-?\d{1,15}(?:\.\d{1,6})?$/.test(result)) {
    throw new Error(`Ops response has an invalid ${field}.`);
  }
  return result;
}

function integer(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Ops response has an invalid ${field}.`);
  }
  return value as number;
}

function scale(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 4) {
    throw new Error('Ops response has an invalid currency scale.');
  }
  return value as number;
}

export function parseEmployeeSession(body: unknown): OpsEmployeeSession {
  if (!isRecord(body) || !isRecord(body.employee)) {
    throw new Error('The employee login response is malformed.');
  }
  const employee = body.employee;
  const expiresAt = Date.parse(isoText(body.expiresAt, 'expiresAt'));
  return {
    token: nonEmpty(body.employeeSessionToken, 'employee session token'),
    employeeSessionId: nonEmpty(body.employeeSessionId, 'employee session id'),
    employeeUserId: nonEmpty(employee.id, 'employee id'),
    email: nonEmpty(employee.email, 'employee email'),
    displayName: optionalText(employee.displayName),
    role: nonEmpty(employee.role, 'employee role'),
    storeId: nonEmpty(employee.storeId, 'employee store'),
    deviceId: nonEmpty(employee.deviceId, 'employee device'),
    expiresAt,
    signedInAt: Date.now(),
  };
}

export function parseShift(body: unknown): OpsShift {
  if (!isRecord(body)) {
    throw new Error('The shift response is malformed.');
  }
  const status = body.status === 'open' || body.status === 'closed' ? body.status : null;
  if (status === null) {
    throw new Error('The shift response has an unknown status.');
  }
  return {
    id: nonEmpty(body.id, 'shift id'),
    status,
    storeId: nonEmpty(body.storeId, 'shift store'),
    deviceId: nonEmpty(body.deviceId, 'shift device'),
    employeeUserId: nonEmpty(body.employeeUserId, 'shift employee'),
    employeeEmail: optionalText(body.employeeEmail),
    employeeDisplayName: optionalText(body.employeeDisplayName),
    currencyCode: nonEmpty(body.currencyCode, 'currency code'),
    currencyScale: scale(body.currencyScale),
    openingFloat: money(body.openingFloat, 'opening float'),
    openedAt: isoText(body.openedAt, 'openedAt'),
    closedAt: body.closedAt === null ? null : isoText(body.closedAt, 'closedAt'),
    cashTendersTotal: money(body.cashTendersTotal ?? '0', 'cash tenders'),
    changeTotal: money(body.changeTotal ?? '0', 'change'),
    expectedCash: money(body.expectedCash ?? '0', 'expected cash'),
    closingCountedCash:
      body.closingCountedCash === null || body.closingCountedCash === undefined
        ? null
        : money(body.closingCountedCash, 'counted cash'),
    variance:
      body.variance === null || body.variance === undefined
        ? null
        : money(body.variance, 'variance'),
    saleCount: integer(body.saleCount ?? 0, 'sale count'),
    closedByEmail: optionalText(body.closedByEmail),
    closingNote: optionalText(body.closingNote),
  };
}

export function parseState(value: string): OpsState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return EMPTY_OPS_STATE;
  }
  if (!isRecord(parsed)) {
    return EMPTY_OPS_STATE;
  }
  let employeeSession: OpsEmployeeSession | null = null;
  let shift: OpsShift | null = null;
  try {
    if (isRecord(parsed.employeeSession)) {
      employeeSession = parseEmployeeSession({
        employeeSessionToken: parsed.employeeSession.token,
        employeeSessionId: parsed.employeeSession.employeeSessionId,
        expiresAt:
          typeof parsed.employeeSession.expiresAt === 'number'
            ? new Date(parsed.employeeSession.expiresAt).toISOString()
            : parsed.employeeSession.expiresAt,
        employee: {
          id: parsed.employeeSession.employeeUserId,
          email: parsed.employeeSession.email,
          displayName: parsed.employeeSession.displayName,
          role: parsed.employeeSession.role,
          storeId: parsed.employeeSession.storeId,
          deviceId: parsed.employeeSession.deviceId,
        },
      });
      employeeSession.signedInAt =
        typeof parsed.employeeSession.signedInAt === 'number'
          ? parsed.employeeSession.signedInAt
          : Date.now();
      // parseEmployeeSession expects an ISO timestamp; restore the stored epoch.
      employeeSession.expiresAt =
        typeof parsed.employeeSession.expiresAt === 'number'
          ? parsed.employeeSession.expiresAt
          : Date.parse(parsed.employeeSession.expiresAt as string);
      if (parsed.employeeSession.offline === true) {
        employeeSession.offline = true;
      }
    }
    if (isRecord(parsed.shift)) {
      shift = parseShift(parsed.shift);
    }
  } catch {
    return EMPTY_OPS_STATE;
  }
  return { employeeSession, shift };
}

export function isEmployeeSessionUsable(
  session: OpsEmployeeSession | null,
  now = Date.now(),
): session is OpsEmployeeSession {
  return session !== null && session.expiresAt > now;
}
