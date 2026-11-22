import type { Database } from '@nozbe/watermelondb';

import { LocalSale } from '../db/models';
import { SyncNetworkError, SyncRequestError, SyncUnauthorizedError } from '../sync/api';

import {
  submitSale,
  submitSaleBatch,
  SaleUploadRejectedError,
  type SaleFetchLike,
  type SaleBatchResult,
} from './api';
import { getLocalSale, listPendingLocalSales, toSaleInput } from './local';

/**
 * At-least-once upload of locally committed sales.
 *
 * Delivery state is separate from the receipt. The same client sale id is sent on
 * every retry; a lost HTTP response followed by a retry therefore resolves to the
 * original server sale. A permanent domain rejection is recorded for review, never
 * deleted and never turned into a second sale.
 */

export type UploadStatus = 'synced' | 'pending' | 'rejected' | 'conflict';

export interface UploadOutcome {
  clientSaleId: string;
  status: UploadStatus;
  error?: string;
}

const inFlight = new Set<string>();
const syncLocks = new WeakMap<Database, Promise<void>>();

export interface UploadOptions {
  db: Database;
  baseUrl: string;
  token: string;
  fetchImpl?: SaleFetchLike;
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'Sale upload failed.';
}

async function updateDelivery(
  db: Database,
  sale: LocalSale,
  mutator: (record: LocalSale) => void,
): Promise<void> {
  await db.write(async () => {
    await sale.update(mutator);
  });
}

export async function uploadLocalSale(
  options: UploadOptions,
  clientSaleId: string,
): Promise<UploadOutcome> {
  if (inFlight.has(clientSaleId)) {
    return { clientSaleId, status: 'pending', error: 'Upload already in progress.' };
  }
  inFlight.add(clientSaleId);
  try {
    const detail = await getLocalSale(options.db, clientSaleId);
    if (!detail) {
      throw new Error('Local sale not found.');
    }
    if (detail.sale.status === 'synced') {
      return { clientSaleId, status: 'synced' };
    }
    if (detail.sale.status === 'rejected' || detail.sale.status === 'conflict') {
      return {
        clientSaleId,
        status: detail.sale.status,
        error: detail.sale.lastError ?? undefined,
      };
    }

    // Version-2 receipts were committed before shifts existed. They cannot satisfy the
    // current server contract, so keep them locally for review instead of retrying
    // forever or inventing a shift link after the fact.
    if (!detail.sale.shiftId || !detail.sale.employeeSessionToken) {
      const message =
        'This receipt predates shift tracking and cannot be uploaded. Review it on the terminal.';
      await updateDelivery(options.db, detail.sale, (record) => {
        record.status = 'rejected';
        record.lastError = message;
        record.lastErrorCode = 'LEGACY_SALE';
      });
      return { clientSaleId, status: 'rejected', error: message };
    }

    await updateDelivery(options.db, detail.sale, (record) => {
      record.attemptCount += 1;
    });

    try {
      const submission = await submitSale({
        baseUrl: options.baseUrl,
        token: options.token,
        employeeSessionToken: detail.sale.employeeSessionToken,
        input: toSaleInput(detail),
        fetchImpl: options.fetchImpl,
      });
      await updateDelivery(options.db, detail.sale, (record) => {
        record.status = 'synced';
        record.serverSaleId = submission.sale.id;
        record.serverSaleNumber = submission.sale.saleNumber;
        record.serverCreatedAt = Date.parse(submission.sale.serverCreatedAt);
        record.syncedAt = Date.now();
        record.lastError = null;
        record.lastErrorCode = null;
      });
      return { clientSaleId, status: 'synced' };
    } catch (error) {
      if (error instanceof SaleUploadRejectedError) {
        const conflict = error.code === 'IDEMPOTENCY_CONFLICT';
        await updateDelivery(options.db, detail.sale, (record) => {
          record.status = conflict ? 'conflict' : 'rejected';
          record.lastError = error.message;
          record.lastErrorCode = error.code;
        });
        return {
          clientSaleId,
          status: conflict ? 'conflict' : 'rejected',
          error: error.message,
        };
      }

      await updateDelivery(options.db, detail.sale, (record) => {
        record.lastError = messageFor(error);
        record.lastErrorCode =
          error instanceof SyncUnauthorizedError
            ? 'UNAUTHORIZED'
            : error instanceof SyncNetworkError
              ? 'NETWORK'
              : error instanceof SyncRequestError
                ? `HTTP_${error.status}`
                : 'RETRY';
      });
      throw error;
    }
  } finally {
    inFlight.delete(clientSaleId);
  }
}

export interface SyncPendingResult {
  attempted: number;
  synced: number;
  rejected: number;
  conflict: number;
  failed: number;
  firstError?: string;
}

interface BatchSale {
  sale: LocalSale;
  input: ReturnType<typeof toSaleInput>;
  employeeSessionToken: string;
}

function isBatchRetryable(error: unknown): boolean {
  return (
    error instanceof SyncNetworkError ||
    (error instanceof SyncRequestError && error.status >= 500)
  );
}

function retryCode(error: unknown): string {
  return error instanceof SyncUnauthorizedError
    ? 'UNAUTHORIZED'
    : error instanceof SyncNetworkError
      ? 'NETWORK'
      : error instanceof SyncRequestError
        ? `HTTP_${error.status}`
        : 'RETRY';
}

async function markBatchResult(
  db: Database,
  sale: LocalSale,
  result: SaleBatchResult,
): Promise<UploadOutcome> {
  if (result.status === 'accepted' && result.sale) {
    await updateDelivery(db, sale, (record) => {
      record.status = 'synced';
      record.serverSaleId = result.sale!.id;
      record.serverSaleNumber = result.sale!.saleNumber;
      record.serverCreatedAt = Date.parse(result.sale!.serverCreatedAt);
      record.syncedAt = Date.now();
      record.lastError = null;
      record.lastErrorCode = null;
    });
    return { clientSaleId: sale.clientSaleId, status: 'synced' };
  }

  const code = result.code ?? 'SYNC_REJECTED';
  const conflict = code === 'IDEMPOTENCY_CONFLICT';
  const message = result.error ?? 'The server rejected this sale.';
  await updateDelivery(db, sale, (record) => {
    record.status = conflict ? 'conflict' : 'rejected';
    record.lastError = message;
    record.lastErrorCode = code;
  });
  return {
    clientSaleId: sale.clientSaleId,
    status: conflict ? 'conflict' : 'rejected',
    error: message,
  };
}

async function uploadBatch(
  options: UploadOptions,
  sales: BatchSale[],
  result: SyncPendingResult,
): Promise<void> {
  if (sales.length === 0) {
    return;
  }

  try {
    const response = await submitSaleBatch({
      baseUrl: options.baseUrl,
      token: options.token,
      items: sales.map((entry) => ({
        employeeSessionToken: entry.employeeSessionToken,
        input: entry.input,
      })),
      fetchImpl: options.fetchImpl,
    });

    for (const [index, entry] of sales.entries()) {
      const batchResult = response.results.find((item) => item.index === index);
      if (!batchResult) {
        throw new SaleUploadRejectedError(
          502,
          'INVALID_SYNC_RESULT',
          'The server omitted a result for one queued sale.',
        );
      }
      const outcome = await markBatchResult(options.db, entry.sale, batchResult);
      if (outcome.status === 'synced') {
        result.synced += 1;
      } else if (outcome.status === 'conflict') {
        result.conflict += 1;
      } else {
        result.rejected += 1;
      }
    }
  } catch (error) {
    if (sales.length > 1 && isBatchRetryable(error)) {
      const midpoint = Math.ceil(sales.length / 2);
      await uploadBatch(options, sales.slice(0, midpoint), result);
      await uploadBatch(options, sales.slice(midpoint), result);
      return;
    }

    result.failed += sales.length;
    if (!result.firstError) {
      result.firstError = messageFor(error);
    }
    await Promise.all(
      sales.map((entry) =>
        updateDelivery(options.db, entry.sale, (record) => {
          record.lastError = messageFor(error);
          record.lastErrorCode = retryCode(error);
        }),
      ),
    );
    if (!isBatchRetryable(error)) {
      throw error;
    }
  }
}

/**
 * Uploads pending sales in complete-sale batches. A transport failure splits a batch
 * recursively so one problematic atomic unit cannot block the rest of the queue.
 */
async function syncPendingSalesUnlocked(options: UploadOptions): Promise<SyncPendingResult> {
  const pending = await listPendingLocalSales(options.db);
  const result: SyncPendingResult = {
    attempted: 0,
    synced: 0,
    rejected: 0,
    conflict: 0,
    failed: 0,
  };

  const batch: BatchSale[] = [];
  for (const sale of pending) {
    result.attempted += 1;
    if (!sale.shiftId || !sale.employeeSessionToken) {
      const message =
        'This receipt predates shift tracking and cannot be uploaded. Review it on the terminal.';
      await updateDelivery(options.db, sale, (record) => {
        record.status = 'rejected';
        record.lastError = message;
        record.lastErrorCode = 'LEGACY_SALE';
      });
      result.rejected += 1;
      continue;
    }
    if (pending.length === 1) {
      try {
        const outcome = await uploadLocalSale(options, sale.clientSaleId);
        if (outcome.status === 'synced') {
          result.synced += 1;
        } else if (outcome.status === 'conflict') {
          result.conflict += 1;
        } else if (outcome.status === 'rejected') {
          result.rejected += 1;
        }
      } catch (error) {
        result.failed += 1;
        result.firstError = messageFor(error);
      }
      return result;
    }
    await updateDelivery(options.db, sale, (record) => {
      record.attemptCount += 1;
    });
    const detail = await getLocalSale(options.db, sale.clientSaleId);
    if (!detail) {
      throw new Error('Local sale not found.');
    }
    batch.push({
      sale,
      input: toSaleInput(detail),
      employeeSessionToken: sale.employeeSessionToken,
    });
  }

  await uploadBatch(options, batch, result);
  return result;
}

/**
 * Serializes queue workers per local database. A foreground retry and a background
 * reconnect must not race acknowledgements for the same pending snapshot.
 */
export function syncPendingSales(options: UploadOptions): Promise<SyncPendingResult> {
  const previous = syncLocks.get(options.db) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  syncLocks.set(options.db, current);

  return previous
    .catch(() => undefined)
    .then(() => syncPendingSalesUnlocked(options))
    .finally(() => {
      release();
      if (syncLocks.get(options.db) === current) {
        syncLocks.delete(options.db);
      }
    });
}

export async function pendingSaleCount(db: Database): Promise<number> {
  return listPendingLocalSales(db).then((sales) => sales.length);
}

/** Test/debug convenience: the local row for a client sale id. */
export async function localSaleRow(
  db: Database,
  clientSaleId: string,
): Promise<LocalSale | null> {
  const detail = await getLocalSale(db, clientSaleId);
  return detail?.sale ?? null;
}
