/**
 * Offline PIN sign-in (OPEN-DECISIONS #11, approved 2026-12-21).
 *
 * Each online PIN sign-in brings an "offline pass" for this till: a second employee
 * session (7 days) plus a PBKDF2-SHA256 verifier of the PIN. Without internet the till
 * checks the PIN against the verifier and signs the employee in with the pass token.
 * The server accepts that token only for uploads made inside the pass window (sales and
 * drawers opened offline), never for live actions such as closing a drawer.
 *
 * Threat model: someone who copies the app's private data from a rooted till can try
 * all 10,000 four-digit PINs against the verifier. Mitigations: app-private storage,
 * 100k PBKDF2 rounds, 7-day expiry, a PIN reset or removing the employee cancels the
 * pass on the server, and the server audits every drawer opened offline.
 */
import type { Database } from '@nozbe/watermelondb';
import { Q } from '@nozbe/watermelondb';

import NativePosDevice from '../../specs/NativePosDevice';
import type { AppSetting } from '../db/models';
import { setSetting } from '../db/settings';
import type { SaleFetchLike } from '../sales/api';
import { createClientSaleId } from '../sales/local';
import { normalizeBaseUrl, SyncNetworkError } from '../sync/api';

import type { OpsEmployeeSession, OpsShift } from './types';

export interface OfflinePass {
  employeeUserId: string;
  email: string;
  displayName: string | null;
  role: string;
  storeId: string;
  deviceId: string;
  token: string;
  sessionId: string;
  expiresAt: number;
  salt: string;
  iterations: number;
  verifier: string;
}

export interface PendingShift {
  shiftId: string;
  openedAt: string;
  openingFloat: string;
  employeeToken: string;
}

const PASSES_KEY = 'ops.offline_passes';
const FAILURES_KEY = 'ops.offline_pin_failures';
const PENDING_SHIFTS_KEY = 'ops.pending_shifts';
export const OFFLINE_PIN_MAX_ATTEMPTS = 5;
export const OFFLINE_PIN_LOCK_MS = 5 * 60 * 1000;
const OFFLINE_SESSION_MS = 12 * 60 * 60 * 1000;

async function readJson<T>(db: Database, key: string, fallback: T): Promise<T> {
  const rows = await db
    .get<AppSetting>('app_settings')
    .query(Q.where('setting_key', key))
    .fetch();
  try {
    return rows[0]?.value ? (JSON.parse(rows[0].value) as T) : fallback;
  } catch {
    return fallback;
  }
}

const HEX = /^[0-9a-f]+$/;

/** Reads the pass from an online login response; null if the server sent none. */
export function parseOfflinePass(
  body: unknown,
  session: OpsEmployeeSession,
): OfflinePass | null {
  const pass = (body as { offlinePass?: Record<string, unknown> } | null)
    ?.offlinePass;
  if (!pass || typeof pass !== 'object') return null;
  const { token, sessionId, expiresAt, salt, iterations, verifier } = pass;
  if (
    typeof token !== 'string' ||
    typeof sessionId !== 'string' ||
    !/^[0-9a-f-]{36}$/i.test(sessionId) ||
    token.length < 20 ||
    typeof expiresAt !== 'string' ||
    Number.isNaN(Date.parse(expiresAt)) ||
    typeof salt !== 'string' ||
    !HEX.test(salt) ||
    typeof verifier !== 'string' ||
    !HEX.test(verifier) ||
    verifier.length !== 64 ||
    typeof iterations !== 'number' ||
    !Number.isInteger(iterations) ||
    iterations < 10_000
  ) {
    return null;
  }
  return {
    employeeUserId: session.employeeUserId,
    email: session.email,
    displayName: session.displayName,
    role: session.role,
    storeId: session.storeId,
    deviceId: session.deviceId,
    token,
    sessionId,
    expiresAt: Date.parse(expiresAt),
    salt,
    iterations,
    verifier,
  };
}

export async function savePass(
  db: Database,
  pass: OfflinePass,
  now = Date.now(),
): Promise<void> {
  const all = await readJson<Record<string, OfflinePass>>(db, PASSES_KEY, {});
  const kept = Object.fromEntries(
    Object.entries(all).filter(([, p]) => p.expiresAt > now),
  );
  kept[pass.employeeUserId] = pass;
  await setSetting(db, PASSES_KEY, JSON.stringify(kept));
  await clearFailures(db, pass.employeeUserId);
}

export async function loadPass(
  db: Database,
  employeeUserId: string,
  now = Date.now(),
): Promise<OfflinePass | null> {
  const pass = (
    await readJson<Record<string, OfflinePass>>(db, PASSES_KEY, {})
  )[employeeUserId];
  return pass && pass.expiresAt > now ? pass : null;
}

async function clearFailures(
  db: Database,
  employeeUserId: string,
): Promise<void> {
  const all = await readJson<Record<string, { count: number; until: number }>>(
    db,
    FAILURES_KEY,
    {},
  );
  if (all[employeeUserId]) {
    delete all[employeeUserId];
    await setSetting(db, FAILURES_KEY, JSON.stringify(all));
  }
}

export type PinHasher = (
  pin: string,
  saltHex: string,
  iterations: number,
) => Promise<string>;

const nativeHasher: PinHasher = async (pin, saltHex, iterations) => {
  if (!NativePosDevice)
    throw new Error('Offline sign-in is not available on this device.');
  return NativePosDevice.pbkdf2Sha256(pin, saltHex, iterations, 32);
};

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  // Same time for every wrong PIN, so timing does not reveal how close a guess was.
  // eslint-disable-next-line no-bitwise
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Checks a PIN offline. Five wrong PINs lock offline sign-in for that employee for
 * five minutes (stored, so restarting the app does not reset it).
 */
export async function signInOffline(
  db: Database,
  employeeUserId: string,
  pin: string,
  hasher: PinHasher = nativeHasher,
  now = Date.now(),
): Promise<OpsEmployeeSession> {
  const pass = await loadPass(db, employeeUserId, now);
  if (!pass) {
    throw new Error(
      'No internet, and this employee has not signed in on this till in the last 7 days. Connect to sign in.',
    );
  }
  const failures = await readJson<
    Record<string, { count: number; until: number }>
  >(db, FAILURES_KEY, {});
  const mine = failures[employeeUserId] ?? { count: 0, until: 0 };
  if (mine.until > now) {
    throw new Error('Too many incorrect PINs. Try again in a few minutes.');
  }
  if (!sameHex(await hasher(pin, pass.salt, pass.iterations), pass.verifier)) {
    const count = mine.until && mine.until <= now ? 1 : mine.count + 1;
    failures[employeeUserId] =
      count >= OFFLINE_PIN_MAX_ATTEMPTS
        ? { count: 0, until: now + OFFLINE_PIN_LOCK_MS }
        : { count, until: 0 };
    await setSetting(db, FAILURES_KEY, JSON.stringify(failures));
    const left = OFFLINE_PIN_MAX_ATTEMPTS - count;
    throw new Error(
      left > 0
        ? `That PIN is not valid. ${left} attempt${
            left === 1 ? '' : 's'
          } remaining.`
        : 'Too many incorrect PINs. Try again in a few minutes.',
    );
  }
  await clearFailures(db, employeeUserId);
  return {
    token: pass.token,
    employeeSessionId: pass.sessionId,
    employeeUserId,
    email: pass.email,
    displayName: pass.displayName,
    role: pass.role,
    storeId: pass.storeId,
    deviceId: pass.deviceId,
    expiresAt: Math.min(pass.expiresAt, now + OFFLINE_SESSION_MS),
    signedInAt: now,
    offline: true,
  };
}

/** A drawer opened without internet; the server gets it later with the same id. */
export async function openShiftOffline(
  db: Database,
  session: OpsEmployeeSession,
  openingFloat: string,
  currency: { code: string; scale: number },
  now = new Date(),
): Promise<OpsShift> {
  const pending: PendingShift = {
    shiftId: createClientSaleId(),
    openedAt: now.toISOString(),
    openingFloat,
    employeeToken: session.token,
  };
  const queue = await readJson<PendingShift[]>(db, PENDING_SHIFTS_KEY, []);
  await setSetting(db, PENDING_SHIFTS_KEY, JSON.stringify([...queue, pending]));
  return {
    id: pending.shiftId,
    status: 'open',
    storeId: session.storeId,
    deviceId: session.deviceId,
    employeeUserId: session.employeeUserId,
    employeeEmail: session.email,
    employeeDisplayName: session.displayName,
    currencyCode: currency.code,
    currencyScale: currency.scale,
    openingFloat,
    openedAt: pending.openedAt,
    closedAt: null,
    cashTendersTotal: '0',
    changeTotal: '0',
    expectedCash: openingFloat,
    closingCountedCash: null,
    variance: null,
    saleCount: 0,
    closedByEmail: null,
    closingNote: null,
  };
}

/**
 * Uploads drawers opened offline, oldest first. Returns how many are still waiting:
 * sales must not upload while their drawer is unknown to the server. A drawer the
 * server refuses outright is dropped, so its sales upload and show the server's reason.
 */
export async function uploadPendingShifts(options: {
  db: Database;
  baseUrl: string;
  token: string;
  fetchImpl?: SaleFetchLike;
}): Promise<{ waiting: number; error: string | null }> {
  const { db } = options;
  const queue = await readJson<PendingShift[]>(db, PENDING_SHIFTS_KEY, []);
  const doFetch = options.fetchImpl ?? (fetch as unknown as SaleFetchLike);
  let error: string | null = null;
  const remaining: PendingShift[] = [];
  for (const [index, item] of queue.entries()) {
    let response: { ok: boolean; status: number; json: () => Promise<unknown> };
    try {
      response = await doFetch(
        `${normalizeBaseUrl(options.baseUrl)}/api/sync/shifts`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${options.token}`,
            'X-Employee-Session': item.employeeToken,
          },
          body: JSON.stringify({
            shiftId: item.shiftId,
            openedAt: item.openedAt,
            openingFloat: item.openingFloat,
          }),
        },
      );
    } catch {
      remaining.push(...queue.slice(index));
      error = new SyncNetworkError().message;
      break;
    }
    if (response.ok) continue;
    if (response.status >= 500 || response.status === 429) {
      remaining.push(...queue.slice(index));
      error =
        'The server could not record a drawer opened offline. It will retry.';
      break;
    }
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    error = `A drawer opened offline was refused: ${String(
      body?.error ?? response.status,
    )}`;
  }
  await setSetting(db, PENDING_SHIFTS_KEY, JSON.stringify(remaining));
  return { waiting: remaining.length, error };
}
