import { appSchema, Q, tableSchema } from '@nozbe/watermelondb';
import LokiJSAdapter from '@nozbe/watermelondb/adapters/lokijs';

import { createDatabase } from '../src/db/create';
import type { LocalSale } from '../src/db/models';
import { catalogMigrations, catalogSchema } from '../src/db/schema';
import { setSetting } from '../src/db/settings';
import {
  closeShift,
  fetchCurrentShift,
  loginEmployee,
  logoutEmployee,
  openShift as openShiftRequest,
  OpsRequestError,
  OpsUnauthorizedError,
} from '../src/ops/api';
import { clearOpsState, loadOpsState, saveOpsState } from '../src/ops/storage';
import {
  EMPTY_OPS_STATE,
  isEmployeeSessionUsable,
  parseEmployeeSession,
  parseShift,
} from '../src/ops/types';
import type { SaleFetchInit, SaleFetchLike } from '../src/sales/api';
import {
  closeTestAdapter,
  createTestDatabase,
} from '../test-utils/catalog';
import {
  closedShift,
  employeeSession,
  openShift,
} from '../test-utils/ops';
import {
  CLIENT_SALE_ID,
  EMPLOYEE_ID,
  EMPLOYEE_SESSION_ID,
  EMPLOYEE_SESSION_TOKEN,
  SHIFT_ID,
  STORE_ID,
} from '../test-utils/sales';

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function loginBody() {
  const session = employeeSession();
  return {
    employeeSessionToken: session.token,
    employeeSessionId: session.employeeSessionId,
    expiresAt: new Date(session.expiresAt).toISOString(),
    employee: {
      id: session.employeeUserId,
      email: session.email,
      displayName: session.displayName,
      role: session.role,
      storeId: session.storeId,
      deviceId: session.deviceId,
    },
  };
}

interface RecordedCall {
  url: string;
  init?: SaleFetchInit;
}

function recordingFetch(response: ReturnType<typeof jsonResponse>): {
  calls: RecordedCall[];
  fetchImpl: SaleFetchLike;
} {
  const calls: RecordedCall[] = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response;
    },
  };
}

describe('OPS mobile API', () => {
  it('sends the PIN login payload and parses the online employee session', async () => {
    const recorder = recordingFetch(jsonResponse(201, loginBody()));

    const session = await loginEmployee({
      baseUrl: 'http://server.test/',
      token: 'device-token',
      employeeUserId: EMPLOYEE_ID,
      pin: '1234',
      fetchImpl: recorder.fetchImpl,
    });

    expect(recorder.calls).toHaveLength(1);
    const [call] = recorder.calls;
    expect(call.url).toBe('http://server.test/api/sync/employees/login');
    expect(call.init?.method).toBe('POST');
    expect(call.init?.headers).toMatchObject({
      Authorization: 'Bearer device-token',
      'Content-Type': 'application/json',
    });
    expect(call.init?.headers?.['X-Employee-Session']).toBeUndefined();
    expect(JSON.parse(call.init?.body ?? '{}')).toEqual({
      employeeUserId: EMPLOYEE_ID,
      pin: '1234',
    });
    expect(session).toMatchObject({
      token: EMPLOYEE_SESSION_TOKEN,
      employeeSessionId: EMPLOYEE_SESSION_ID,
      employeeUserId: EMPLOYEE_ID,
      displayName: 'Owner',
      role: 'owner',
      storeId: STORE_ID,
    });
    expect(isEmployeeSessionUsable(session)).toBe(true);
  });

  it('keeps a rejected PIN as a retryable error and a lockout as an HTTP error', async () => {
    const rejected = recordingFetch(
      jsonResponse(401, { error: 'Incorrect PIN. 4 attempts remaining.' }),
    );
    await expect(
      loginEmployee({
        baseUrl: 'http://server.test',
        token: 'device-token',
        employeeUserId: EMPLOYEE_ID,
        pin: '0000',
        fetchImpl: rejected.fetchImpl,
      }),
    ).rejects.toMatchObject({
      name: 'OpsUnauthorizedError',
      message: 'Incorrect PIN. 4 attempts remaining.',
    });

    const locked = recordingFetch(
      jsonResponse(429, {
        error: 'Too many PIN attempts. Try again in 300 seconds.',
      }),
    );
    await expect(
      loginEmployee({
        baseUrl: 'http://server.test',
        token: 'device-token',
        employeeUserId: EMPLOYEE_ID,
        pin: '0000',
        fetchImpl: locked.fetchImpl,
      }),
    ).rejects.toBeInstanceOf(OpsRequestError);
    await expect(
      loginEmployee({
        baseUrl: 'http://server.test',
        token: 'device-token',
        employeeUserId: EMPLOYEE_ID,
        pin: '0000',
        fetchImpl: locked.fetchImpl,
      }),
    ).rejects.toMatchObject({
      status: 429,
      message: 'Too many PIN attempts. Try again in 300 seconds.',
    });
  });

  it('fetches, opens and closes shifts with the employee session header', async () => {
    const noShift = recordingFetch(jsonResponse(200, { shift: null }));
    await expect(
      fetchCurrentShift({
        baseUrl: 'http://server.test',
        token: 'device-token',
        employeeToken: EMPLOYEE_SESSION_TOKEN,
        fetchImpl: noShift.fetchImpl,
      }),
    ).resolves.toBeNull();
    expect(noShift.calls[0]).toMatchObject({
      url: 'http://server.test/api/sync/shifts',
      init: { method: 'GET' },
    });
    expect(noShift.calls[0].init?.headers?.['X-Employee-Session']).toBe(
      EMPLOYEE_SESSION_TOKEN,
    );

    const opened = recordingFetch(
      jsonResponse(201, { shift: openShift({ openingFloat: '50' }) }),
    );
    const shift = await openShiftRequest({
      baseUrl: 'http://server.test',
      token: 'device-token',
      employeeToken: EMPLOYEE_SESSION_TOKEN,
      openingFloat: '50',
      fetchImpl: opened.fetchImpl,
    });
    expect(opened.calls[0].url).toBe('http://server.test/api/sync/shifts');
    expect(opened.calls[0].init?.method).toBe('POST');
    expect(JSON.parse(opened.calls[0].init?.body ?? '{}')).toEqual({
      openingFloat: '50',
    });
    expect(shift).toMatchObject({
      id: SHIFT_ID,
      status: 'open',
      expectedCash: '72',
      saleCount: 1,
    });

    const closed = recordingFetch(
      jsonResponse(200, { shift: closedShift() }),
    );
    const summary = await closeShift({
      baseUrl: 'http://server.test',
      token: 'device-token',
      employeeToken: EMPLOYEE_SESSION_TOKEN,
      shiftId: SHIFT_ID,
      countedCash: '70',
      note: 'Short by two',
      fetchImpl: closed.fetchImpl,
    });
    expect(closed.calls[0].url).toBe(
      `http://server.test/api/sync/shifts/${SHIFT_ID}/close`,
    );
    expect(JSON.parse(closed.calls[0].init?.body ?? '{}')).toEqual({
      countedCash: '70',
      note: 'Short by two',
    });
    expect(summary).toMatchObject({
      status: 'closed',
      closingCountedCash: '70',
      variance: '-2',
    });
  });

  it('signs out with the exact session token and treats a 401 as already signed out', async () => {
    const recorder = recordingFetch(jsonResponse(200, { ok: true }));
    await logoutEmployee({
      baseUrl: 'http://server.test',
      token: 'device-token',
      employeeToken: EMPLOYEE_SESSION_TOKEN,
      fetchImpl: recorder.fetchImpl,
    });
    expect(recorder.calls[0].url).toBe(
      'http://server.test/api/sync/employees/logout',
    );
    expect(recorder.calls[0].init?.headers?.['X-Employee-Session']).toBe(
      EMPLOYEE_SESSION_TOKEN,
    );

    const expired = recordingFetch(
      jsonResponse(401, { error: 'The employee session is not valid.' }),
    );
    await expect(
      logoutEmployee({
        baseUrl: 'http://server.test',
        token: 'device-token',
        employeeToken: EMPLOYEE_SESSION_TOKEN,
        fetchImpl: expired.fetchImpl,
      }),
    ).rejects.toBeInstanceOf(OpsUnauthorizedError);
  });

  it('rejects malformed shift and login payloads instead of guessing', () => {
    expect(() => parseShift({ ...openShift(), openingFloat: 'not-money' })).toThrow(
      'opening float',
    );
    expect(() => parseShift({ ...openShift(), status: 'paused' })).toThrow(
      'unknown status',
    );
    expect(() =>
      parseEmployeeSession({
        employeeSessionToken: 'token',
        employeeSessionId: EMPLOYEE_SESSION_ID,
        expiresAt: 'not-a-date',
        employee: {},
      }),
    ).toThrow();
  });
});

describe('OPS cached state', () => {
  it('round-trips the employee session and open shift, then clears them', async () => {
    const { db, adapter } = createTestDatabase();
    try {
      const state = {
        employeeSession: employeeSession(),
        shift: openShift(),
      };
      await saveOpsState(db, state);
      await expect(loadOpsState(db)).resolves.toMatchObject({
        employeeSession: {
          token: EMPLOYEE_SESSION_TOKEN,
          employeeSessionId: EMPLOYEE_SESSION_ID,
          employeeUserId: EMPLOYEE_ID,
        },
        shift: {
          id: SHIFT_ID,
          status: 'open',
          expectedCash: '72',
        },
      });

      await clearOpsState(db);
      await expect(loadOpsState(db)).resolves.toEqual(EMPTY_OPS_STATE);
    } finally {
      closeTestAdapter(adapter);
    }
  });

  it('treats corrupt or expired state as signed out', async () => {
    const { db, adapter } = createTestDatabase();
    try {
      await setSetting(db, 'ops.state', '{not-json');
      await expect(loadOpsState(db)).resolves.toEqual(EMPTY_OPS_STATE);

      const expired = employeeSession({ expiresAt: Date.now() - 1 });
      await saveOpsState(db, { employeeSession: expired, shift: openShift() });
      const loaded = await loadOpsState(db);
      expect(loaded.employeeSession?.token).toBe(EMPLOYEE_SESSION_TOKEN);
      expect(isEmployeeSessionUsable(loaded.employeeSession)).toBe(false);
    } finally {
      closeTestAdapter(adapter);
    }
  });
});

describe('OPS schema migration', () => {
  it('upgrades a version-2 receipt in place and leaves its sale snapshot intact', async () => {
    const newColumns = new Set([
      'employee_session_id',
      'employee_session_token',
      'shift_id',
    ]);
    const v2Schema = appSchema({
      version: 2,
      tables: Object.values(catalogSchema.tables).map((table) =>
        tableSchema({
          name: table.name,
          columns:
            table.name === 'local_sales'
              ? table.columnArray.filter((column) => !newColumns.has(column.name))
              : table.columnArray,
          unsafeSql: table.unsafeSql,
        }),
      ),
    });

    const v2Adapter = new LokiJSAdapter({
      dbName: `migration-${Math.random().toString(36).slice(2)}`,
      schema: v2Schema,
      useWebWorker: false,
      useIncrementalIndexedDB: false,
    });
    const v2Db = createDatabase(v2Adapter);
    await v2Db.write(async () => {
      await v2Db.get<LocalSale>('local_sales').create((record) => {
        record.clientSaleId = CLIENT_SALE_ID;
        record.storeId = STORE_ID;
        record.storeName = 'Test Store';
        record.employeeUserId = EMPLOYEE_ID;
        record.employeeEmail = 'owner@example.test';
        record.status = 'pending';
        record.currencyCode = 'USD';
        record.currencyScale = 2;
        record.taxRate = '0.1';
        record.taxInclusive = false;
        record.taxRounding = 'half_up';
        record.subtotal = '10';
        record.discountTotal = '0';
        record.taxTotal = '1';
        record.total = '11';
        record.tendersTotal = '11';
        record.changeTotal = '0';
        record.clientCreatedAt = Date.parse('2026-01-01T00:00:00.000Z');
        record.attemptCount = 0;
      });
    });

    const v3Adapter = await v2Adapter.testClone({
      schema: catalogSchema,
      migrations: catalogMigrations,
    });
    const v3Db = createDatabase(v3Adapter);
    try {
      const [upgraded] = await v3Db
        .get<LocalSale>('local_sales')
        .query(Q.where('client_sale_id', CLIENT_SALE_ID))
        .fetch();
      if (!upgraded) {
        throw new Error('The migrated receipt was not found.');
      }
      expect(upgraded.total).toBe('11');
      expect(upgraded.status).toBe('pending');
      expect(upgraded.shiftId).toBeNull();
      expect(upgraded.employeeSessionId).toBeNull();
      expect(upgraded.employeeSessionToken).toBeNull();
    } finally {
      closeTestAdapter(v3Adapter);
    }
  });
});
