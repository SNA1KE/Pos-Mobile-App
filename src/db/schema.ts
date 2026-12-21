import { appSchema, tableSchema } from '@nozbe/watermelondb';
import { schemaMigrations } from '@nozbe/watermelondb/Schema/migrations';

/**
 * Offline terminal schema.
 *
 * Version 1 is the catalog (SYNC-01). Version 2 adds the local sale ledger
 * (SALE-01): a sale, its immutable receipt lines and its tenders are written in one
 * WatermelonDB transaction before any network call. The client sale id is the
 * idempotency key sent to the server; WatermelonDB's local id is separate.
 *
 * Version 3 adds OPS-01 linkage: the open shift and the exact employee session used
 * when the receipt was committed. The session token is stored because a queued sale
 * must be uploaded later with the credential that created it, even if the current
 * employee has changed or that session has since been revoked.
 *
 * Server timestamps are epoch milliseconds and all money/quantity values remain
 * exact decimal strings. No authoritative arithmetic uses a JavaScript float.
 */

const appSettingsTable = tableSchema({
  name: 'app_settings',
  columns: [
    { name: 'setting_key', type: 'string', isIndexed: true },
    { name: 'value', type: 'string' },
  ],
});

const productsTable = tableSchema({
  name: 'products',
  columns: [
    { name: 'external_ref', type: 'string', isIndexed: true },
    { name: 'name', type: 'string' },
    { name: 'description', type: 'string', isOptional: true },
    { name: 'archived_at', type: 'number', isOptional: true },
    { name: 'remote_created_at', type: 'number' },
    { name: 'remote_updated_at', type: 'number' },
  ],
});

const variantsTable = tableSchema({
  name: 'variants',
  columns: [
    { name: 'external_ref', type: 'string', isIndexed: true },
    { name: 'product_external_ref', type: 'string', isIndexed: true },
    { name: 'name', type: 'string' },
    { name: 'sku', type: 'string', isIndexed: true },
    { name: 'barcode', type: 'string', isOptional: true },
    { name: 'selling_price', type: 'string' },
    { name: 'cost', type: 'string', isOptional: true },
    { name: 'attributes_json', type: 'string', isOptional: true },
    { name: 'archived_at', type: 'number', isOptional: true },
    { name: 'remote_updated_at', type: 'number' },
  ],
});

const syncEventsTable = tableSchema({
  name: 'sync_events',
  columns: [
    { name: 'position', type: 'string', isIndexed: true },
    { name: 'event_type', type: 'string' },
    { name: 'applied_at', type: 'number' },
  ],
});

const localSalesTable = tableSchema({
  name: 'local_sales',
  columns: [
    { name: 'client_sale_id', type: 'string', isIndexed: true },
    { name: 'store_id', type: 'string' },
    { name: 'store_name', type: 'string' },
    { name: 'employee_user_id', type: 'string' },
    { name: 'employee_email', type: 'string' },
    { name: 'employee_session_id', type: 'string', isOptional: true },
    { name: 'employee_session_token', type: 'string', isOptional: true },
    { name: 'shift_id', type: 'string', isOptional: true },
    { name: 'status', type: 'string', isIndexed: true },
    { name: 'currency_code', type: 'string' },
    { name: 'currency_scale', type: 'number' },
    { name: 'tax_rate', type: 'string' },
    { name: 'tax_inclusive', type: 'boolean' },
    { name: 'tax_rounding', type: 'string' },
    { name: 'subtotal', type: 'string' },
    { name: 'discount_total', type: 'string' },
    { name: 'tax_total', type: 'string' },
    { name: 'total', type: 'string' },
    { name: 'tenders_total', type: 'string' },
    { name: 'change_total', type: 'string' },
    { name: 'client_created_at', type: 'number' },
    { name: 'server_sale_id', type: 'string', isOptional: true },
    { name: 'server_sale_number', type: 'number', isOptional: true },
    { name: 'server_created_at', type: 'number', isOptional: true },
    { name: 'attempt_count', type: 'number' },
    { name: 'last_error', type: 'string', isOptional: true },
    { name: 'last_error_code', type: 'string', isOptional: true },
    { name: 'synced_at', type: 'number', isOptional: true },
  ],
});

const localSaleLinesTable = tableSchema({
  name: 'local_sale_lines',
  columns: [
    { name: 'sale_client_sale_id', type: 'string', isIndexed: true },
    { name: 'line_number', type: 'number' },
    { name: 'product_id', type: 'string' },
    { name: 'variant_id', type: 'string' },
    { name: 'sku', type: 'string' },
    { name: 'product_name', type: 'string' },
    { name: 'variant_name', type: 'string' },
    { name: 'description', type: 'string', isOptional: true },
    { name: 'quantity', type: 'string' },
    { name: 'unit_price', type: 'string' },
    { name: 'discount', type: 'string' },
    { name: 'subtotal', type: 'string' },
    { name: 'tax_rate', type: 'string' },
    { name: 'tax_amount', type: 'string' },
    { name: 'line_total', type: 'string' },
  ],
});

const localSaleTendersTable = tableSchema({
  name: 'local_sale_tenders',
  columns: [
    { name: 'sale_client_sale_id', type: 'string', isIndexed: true },
    { name: 'tender_type', type: 'string' },
    { name: 'amount', type: 'string' },
    { name: 'reference', type: 'string', isOptional: true },
    { name: 'external_result', type: 'string', isOptional: true },
    { name: 'created_at', type: 'number' },
  ],
});

export const CATALOG_SCHEMA_VERSION = 6;

const remoteSalesTable = tableSchema({
  name: 'remote_sales',
  columns: [
    { name: 'server_sale_id', type: 'string', isIndexed: true },
    { name: 'server_sale_number', type: 'number' },
    { name: 'store_id', type: 'string', isIndexed: true },
    { name: 'employee_user_id', type: 'string' },
    { name: 'shift_id', type: 'string', isOptional: true },
    { name: 'currency_code', type: 'string' },
    { name: 'currency_scale', type: 'number' },
    { name: 'subtotal', type: 'string' },
    { name: 'tax_total', type: 'string' },
    { name: 'discount_total', type: 'string' },
    { name: 'total', type: 'string' },
    { name: 'status', type: 'string' },
    { name: 'client_sale_id', type: 'string', isOptional: true },
    { name: 'source_event_position', type: 'string' },
    { name: 'server_created_at', type: 'number' },
    { name: 'applied_at', type: 'number' },
  ],
});

const remoteSaleLinesTable = tableSchema({
  name: 'remote_sale_lines',
  columns: [
    { name: 'remote_sale_server_id', type: 'string', isIndexed: true },
    { name: 'variant_external_ref', type: 'string', isOptional: true },
    { name: 'sku', type: 'string' },
    { name: 'product_name', type: 'string' },
    { name: 'variant_name', type: 'string', isOptional: true },
    { name: 'quantity', type: 'string' },
    { name: 'unit_price', type: 'string' },
    { name: 'tax_amount', type: 'string' },
    { name: 'line_total', type: 'string' },
  ],
});

const remoteSaleTendersTable = tableSchema({
  name: 'remote_sale_tenders',
  columns: [
    { name: 'remote_sale_server_id', type: 'string', isIndexed: true },
    { name: 'tender_type', type: 'string' },
    { name: 'amount', type: 'string' },
    { name: 'reference', type: 'string', isOptional: true },
  ],
});

const inventoryBalancesTable = tableSchema({
  name: 'inventory_balances',
  columns: [
    { name: 'store_id', type: 'string', isIndexed: true },
    { name: 'variant_external_ref', type: 'string', isIndexed: true },
    { name: 'quantity', type: 'string' },
    { name: 'last_applied_position', type: 'string' },
  ],
});

/** Drawers in this store, from shift events, so every till sees who is working. */
const storeShiftsTable = tableSchema({
  name: 'store_shifts',
  columns: [
    { name: 'shift_id', type: 'string', isIndexed: true },
    { name: 'store_id', type: 'string', isIndexed: true },
    { name: 'device_id', type: 'string' },
    { name: 'employee_user_id', type: 'string' },
    { name: 'status', type: 'string' },
    { name: 'opened_at', type: 'number' },
    { name: 'closed_at', type: 'number', isOptional: true },
    { name: 'closed_by', type: 'string', isOptional: true },
  ],
});

export const catalogSchema = appSchema({
  version: CATALOG_SCHEMA_VERSION,
  tables: [
    appSettingsTable,
    productsTable,
    variantsTable,
    syncEventsTable,
    localSalesTable,
    localSaleLinesTable,
    localSaleTendersTable,
    remoteSalesTable,
    remoteSaleLinesTable,
    remoteSaleTendersTable,
    inventoryBalancesTable,
    storeShiftsTable,
  ],
});

/** `local_sales` as version 2 created it; version 3 adds the shift columns. */
const SHIFT_COLUMNS = ['employee_session_id', 'employee_session_token', 'shift_id'];
const localSalesTableV2 = tableSchema({
  name: 'local_sales',
  columns: localSalesTable.columnArray.filter(
    (column) => !SHIFT_COLUMNS.includes(column.name),
  ),
});

/**
 * Existing version-1 terminals upgrade in place. The catalog tables are not recreated;
 * only the three sale tables are added, so cached products and the outbox cursor
 * survive the update.
 */
export const catalogMigrations = schemaMigrations({
  migrations: [
    {
      toVersion: 2,
      steps: [
        { type: 'create_table', schema: localSalesTableV2 },
        { type: 'create_table', schema: localSaleLinesTable },
        { type: 'create_table', schema: localSaleTendersTable },
      ],
    },
    {
      toVersion: 3,
      steps: [
        {
          type: 'add_columns',
          table: 'local_sales',
          columns: [
            { name: 'employee_session_id', type: 'string', isOptional: true },
            { name: 'employee_session_token', type: 'string', isOptional: true },
            { name: 'shift_id', type: 'string', isOptional: true },
          ],
        },
      ],
    },
    {
      toVersion: 4,
      steps: [
        { type: 'create_table', schema: remoteSalesTable },
        { type: 'create_table', schema: remoteSaleLinesTable },
        { type: 'create_table', schema: remoteSaleTendersTable },
        { type: 'create_table', schema: inventoryBalancesTable },
      ],
    },
    {
      toVersion: 5,
      steps: [
        { type: 'sql', sql: 'CREATE TABLE sync_events_new (id TEXT PRIMARY KEY, _changed TEXT, _status TEXT, position TEXT NOT NULL, event_type TEXT NOT NULL, applied_at INTEGER NOT NULL);' },
        { type: 'sql', sql: 'INSERT INTO sync_events_new (id, _changed, _status, position, event_type, applied_at) SELECT id, _changed, _status, CAST(position AS TEXT), event_type, applied_at FROM sync_events;' },
        { type: 'sql', sql: 'DROP TABLE sync_events;' },
        { type: 'sql', sql: 'ALTER TABLE sync_events_new RENAME TO sync_events;' },
        { type: 'sql', sql: 'CREATE INDEX sync_events_position_idx ON sync_events (position);' },
      ],
    },
    {
      toVersion: 6,
      steps: [{ type: 'create_table', schema: storeShiftsTable }],
    },
  ],
});
