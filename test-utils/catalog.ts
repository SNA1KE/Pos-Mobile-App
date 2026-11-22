import type { Database } from '@nozbe/watermelondb';
import LokiJSAdapter from '@nozbe/watermelondb/adapters/lokijs';

import { createDatabase } from '../src/db/create';
import { catalogMigrations, catalogSchema } from '../src/db/schema';
import type {
  CatalogEvent,
  CatalogPage,
  RemoteProduct,
  RemoteVariant,
} from '../src/sync/types';

/**
 * Test-only LokiJS database built from the same schema, models and migrations as the
 * device SQLite database. No native module is involved, so the sync engine can be
 * exercised in Jest.
 */
export function createTestDatabase(): { adapter: LokiJSAdapter; db: Database } {
  const adapter = new LokiJSAdapter({
    dbName: `test-${Math.random().toString(36).slice(2)}`,
    schema: catalogSchema,
    migrations: catalogMigrations,
    useWebWorker: false,
    useIncrementalIndexedDB: false,
  });
  return { adapter, db: createDatabase(adapter) };
}

/**
 * Stops LokiJS's autosave interval so Jest can exit cleanly after the suite. Tests do
 * not need the persisted copy between cases; `adapter.testClone()` is the explicit
 * restart simulation.
 */
export function closeTestAdapter(adapter: LokiJSAdapter): void {
  const driver = (adapter as unknown as { _driver?: { loki?: { close?: () => void } } })
    ._driver;
  try {
    driver?.loki?.close?.();
  } catch {
    // Adapter may already have been closed by testClone().
  }
}

export const ISO_EARLY = '2026-01-01T10:00:00.000Z';
export const ISO_LATE = '2026-01-02T10:00:00.000Z';

export function makeVariant(
  id: string,
  sku: string,
  overrides: Partial<RemoteVariant> = {},
): RemoteVariant {
  return {
    id,
    name: 'Regular',
    sku,
    barcode: null,
    sellingPrice: '10.000',
    cost: null,
    attributes: null,
    archivedAt: null,
    ...overrides,
  };
}

export function makeProduct(
  id: string,
  name: string,
  variants: RemoteVariant[],
  overrides: Partial<RemoteProduct> = {},
): RemoteProduct {
  return {
    id,
    name,
    description: null,
    archivedAt: null,
    createdAt: ISO_EARLY,
    updatedAt: ISO_EARLY,
    variants,
    ...overrides,
  };
}

export function makeEvent(
  position: string | number,
  product: RemoteProduct,
  eventType = 'product.created',
): CatalogEvent {
  return {
    position: String(position),
    eventType,
    aggregateType: 'product',
    aggregateId: product.id,
    product,
    payload: { product },
    createdAt: ISO_EARLY,
  };
}

export function makePage(
  events: CatalogEvent[],
  options: { cursor?: string | number; hasMore?: boolean; storeId?: string } = {},
): CatalogPage {
  return {
    schemaVersion: 1,
    cursor: String(options.cursor ?? (events.length > 0 ? events[events.length - 1].position : '0')),
    hasMore: options.hasMore ?? false,
    storeId: options.storeId ?? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    events,
  };
}

export interface ResponseSpec {
  page?: CatalogPage;
  error?: Error;
  status?: number;
}

/** Converts the typed page into the raw JSON shape `parseCatalogPage` validates. */
export function wirePage(page: CatalogPage): Record<string, unknown> {
  return {
    schemaVersion: page.schemaVersion,
    cursor: String(page.cursor),
    hasMore: page.hasMore,
    storeId: page.storeId,
    events: page.events.map((event) => ({
      position: String(event.position),
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payload: { v: 1, product: event.product },
      createdAt: event.createdAt,
    })),
  };
}

export interface RecordedFetch {
  calls: string[];
  fetchImpl: (input: string) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
  }>;
}

/**
 * Replays a fixed sequence of pages/errors and records each requested URL so tests can
 * assert the cursor sent by the engine.
 */
export function sequenceFetch(specs: ResponseSpec[]): RecordedFetch {
  const calls: string[] = [];
  let index = 0;

  return {
    calls,
    fetchImpl: async (input: string) => {
      calls.push(input);
      const spec = specs[index];
      index += 1;

      if (!spec) {
        throw new Error(`Unexpected extra sync request: ${input}`);
      }
      if (spec.error) {
        throw spec.error;
      }
      if (!spec.page) {
        return {
          ok: false,
          status: spec.status ?? 500,
          json: async () => ({ error: 'test-server-error' }),
        };
      }

      const page = spec.page;
      return {
        ok: true,
        status: 200,
        json: async () => wirePage(page),
      };
    },
  };
}
