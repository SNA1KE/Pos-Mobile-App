// @ts-expect-error Node built-in under Jest; the app has no Node type definitions.
import { pbkdf2Sync } from 'crypto';

import {
  openShiftOffline,
  parseOfflinePass,
  savePass,
  signInOffline,
  uploadPendingShifts,
  type PinHasher,
} from '../src/ops/offline';
import { parseState } from '../src/ops/types';
import type { OpsEmployeeSession } from '../src/ops/types';
declare const Buffer: { from(value: string, encoding: 'hex'): Uint8Array };

import { closeTestAdapter, createTestDatabase } from '../test-utils/catalog';

const opened: Array<ReturnType<typeof createTestDatabase>> = [];
const testDb = () => {
  const fixture = createTestDatabase();
  opened.push(fixture);
  return fixture;
};
afterEach(() => opened.splice(0).forEach(f => closeTestAdapter(f.adapter)));

const hasher: PinHasher = async (pin, salt, iterations) =>
  pbkdf2Sync(pin, Buffer.from(salt, 'hex'), iterations, 32, 'sha256').toString(
    'hex',
  );

const online: OpsEmployeeSession = {
  token: 'online-token-online-token-online-token-12',
  employeeSessionId: 's1',
  employeeUserId: 'ana',
  email: 'ana@example.test',
  displayName: 'Ana',
  role: 'cashier',
  storeId: 'store-1',
  deviceId: 'device-1',
  expiresAt: Date.now() + 3600_000,
  signedInAt: Date.now(),
};

function loginBody(pin: string, expiresInMs = 7 * 24 * 3600_000) {
  const salt = '00112233445566778899aabbccddeeff';
  return {
    offlinePass: {
      token: 'pass-token-pass-token-pass-token-pass-tok',
      sessionId: '0a1b2c3d-0000-4000-8000-00000000000a',
      expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      salt,
      iterations: 10_000,
      verifier: pbkdf2Sync(
        pin,
        Buffer.from(salt, 'hex'),
        10_000,
        32,
        'sha256',
      ).toString('hex'),
    },
  };
}

test('signs in offline with the right PIN and locks after five wrong ones', async () => {
  const { db } = testDb();
  const pass = parseOfflinePass(loginBody('2468'), online)!;
  expect(pass).not.toBeNull();
  await savePass(db, pass);

  const now = Date.now();
  const session = await signInOffline(db, 'ana', '2468', hasher, now);
  expect(session).toMatchObject({
    token: pass.token,
    employeeSessionId: '0a1b2c3d-0000-4000-8000-00000000000a',
    employeeUserId: 'ana',
    offline: true,
  });
  expect(session.expiresAt).toBeLessThanOrEqual(now + 12 * 3600_000);
  // The offline flag survives a restart.
  expect(
    parseState(JSON.stringify({ employeeSession: session, shift: null }))
      .employeeSession?.offline,
  ).toBe(true);

  for (let i = 4; i >= 1; i--) {
    await expect(signInOffline(db, 'ana', '0000', hasher, now)).rejects.toThrow(
      `${i} attempt`,
    );
  }
  await expect(signInOffline(db, 'ana', '0000', hasher, now)).rejects.toThrow(
    'Too many',
  );
  // Locked even with the right PIN, until five minutes pass.
  await expect(
    signInOffline(db, 'ana', '2468', hasher, now + 60_000),
  ).rejects.toThrow('Too many');
  await expect(
    signInOffline(db, 'ana', '2468', hasher, now + 5 * 60_000 + 1),
  ).resolves.toMatchObject({ offline: true });
});

test('refuses employees without a pass or with an expired one, and bad passes', async () => {
  const { db } = testDb();
  await expect(signInOffline(db, 'ben', '1111', hasher)).rejects.toThrow(
    'last 7 days',
  );
  await savePass(db, parseOfflinePass(loginBody('2468', 1000), online)!);
  await expect(
    signInOffline(db, 'ana', '2468', hasher, Date.now() + 2000),
  ).rejects.toThrow('last 7 days');
  expect(
    parseOfflinePass(
      { offlinePass: { ...loginBody('1').offlinePass, verifier: 'zz' } },
      online,
    ),
  ).toBeNull();
  expect(parseOfflinePass({}, online)).toBeNull();
});

test('a drawer opened offline uploads first, keeps waiting while offline, and is dropped if refused', async () => {
  const { db } = testDb();
  const offline = {
    ...online,
    token: 'pass-token-pass-token-pass-token-pass-tok',
    offline: true,
  };
  const shift = await openShiftOffline(db, offline, '20', {
    code: 'USD',
    scale: 2,
  });
  expect(shift).toMatchObject({
    status: 'open',
    openingFloat: '20',
    expectedCash: '20',
    employeeUserId: 'ana',
  });

  const calls: Array<{ url: string; body: unknown; session: string }> = [];
  const fake =
    (result: 'down' | number) =>
    async (
      url: string,
      init?: { body?: unknown; headers?: Record<string, string> },
    ) => {
      calls.push({
        url,
        body: JSON.parse(String(init?.body)),
        session: init?.headers?.['X-Employee-Session'] ?? '',
      });
      if (result === 'down') throw new TypeError('Network request failed');
      return {
        ok: result < 300,
        status: result,
        json: async () => ({
          error: 'Employee sign-in is required or has expired.',
        }),
      };
    };
  const base = { db, baseUrl: 'http://127.0.0.1:3000', token: 'device' };

  await expect(
    uploadPendingShifts({ ...base, fetchImpl: fake('down') as never }),
  ).resolves.toMatchObject({ waiting: 1 });
  await expect(
    uploadPendingShifts({ ...base, fetchImpl: fake(503) as never }),
  ).resolves.toMatchObject({ waiting: 1 });
  await expect(
    uploadPendingShifts({ ...base, fetchImpl: fake(201) as never }),
  ).resolves.toEqual({ waiting: 0, error: null });
  expect(calls[2]).toMatchObject({
    url: 'http://127.0.0.1:3000/api/sync/shifts',
    body: { shiftId: shift.id, openedAt: shift.openedAt, openingFloat: '20' },
    session: offline.token,
  });
  await expect(
    uploadPendingShifts({ ...base, fetchImpl: fake(201) as never }),
  ).resolves.toEqual({ waiting: 0, error: null });
  expect(calls).toHaveLength(3); // nothing left to send

  await openShiftOffline(db, offline, '5', { code: 'USD', scale: 2 });
  const refused = await uploadPendingShifts({
    ...base,
    fetchImpl: fake(401) as never,
  });
  expect(refused.waiting).toBe(0);
  expect(refused.error).toContain('refused');
});
