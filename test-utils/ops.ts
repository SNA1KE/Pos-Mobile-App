import type { OpsEmployeeSession, OpsShift } from '../src/ops/types';

import {
  EMPLOYEE_ID,
  EMPLOYEE_SESSION_ID,
  EMPLOYEE_SESSION_TOKEN,
  SHIFT_ID,
  STORE_ID,
} from './sales';

const DEVICE_ID = '88888888-8888-4888-8888-888888888888';

export function employeeSession(
  overrides: Partial<OpsEmployeeSession> = {},
): OpsEmployeeSession {
  return {
    token: EMPLOYEE_SESSION_TOKEN,
    employeeSessionId: EMPLOYEE_SESSION_ID,
    employeeUserId: EMPLOYEE_ID,
    email: 'owner@example.test',
    displayName: 'Owner',
    role: 'owner',
    storeId: STORE_ID,
    deviceId: DEVICE_ID,
    expiresAt: Date.now() + 12 * 60 * 60 * 1000,
    signedInAt: Date.now(),
    ...overrides,
  };
}

export function openShift(overrides: Partial<OpsShift> = {}): OpsShift {
  return {
    id: SHIFT_ID,
    status: 'open',
    storeId: STORE_ID,
    deviceId: DEVICE_ID,
    employeeUserId: EMPLOYEE_ID,
    employeeEmail: 'owner@example.test',
    employeeDisplayName: 'Owner',
    currencyCode: 'USD',
    currencyScale: 2,
    openingFloat: '50',
    openedAt: '2026-01-01T08:00:00.000Z',
    closedAt: null,
    cashTendersTotal: '22',
    changeTotal: '0',
    expectedCash: '72',
    closingCountedCash: null,
    variance: null,
    saleCount: 1,
    closedByEmail: null,
    closingNote: null,
    ...overrides,
  };
}

export function closedShift(overrides: Partial<OpsShift> = {}): OpsShift {
  return openShift({
    status: 'closed',
    closedAt: '2026-01-01T16:00:00.000Z',
    closingCountedCash: '70',
    variance: '-2',
    closedByEmail: 'owner@example.test',
    closingNote: 'Short by two',
    ...overrides,
  });
}
