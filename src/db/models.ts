import { Model } from '@nozbe/watermelondb';

/**
 * Local models.
 *
 * WatermelonDB's decorators rely on Babel's legacy-decorator transform, which this
 * React Native/Hermes toolchain does not apply consistently. These models therefore use
 * plain getters/setters over the documented `_getRaw`/`_setRaw` API. Behavior matches
 * the `@field`/`@text` decorators for our schema: values are stored raw in SQLite and
 * exposed as typed properties. This keeps the models valid TypeScript, avoids a Babel
 * plugin-order dependency, and cannot shadow the fields with class initializers.
 */

/** Cached product snapshot keyed by the server's stable `external_ref` (UUID). */
export class Product extends Model {
  static table = 'products';

  get externalRef(): string {
    return this._getRaw('external_ref') as string;
  }
  set externalRef(value: string) {
    this._setRaw('external_ref', value);
  }

  get name(): string {
    return this._getRaw('name') as string;
  }
  set name(value: string) {
    this._setRaw('name', value);
  }

  get description(): string | null {
    return this._getRaw('description') as string | null;
  }
  set description(value: string | null) {
    this._setRaw('description', value);
  }

  get archivedAt(): number | null {
    return this._getRaw('archived_at') as number | null;
  }
  set archivedAt(value: number | null) {
    this._setRaw('archived_at', value);
  }

  get remoteCreatedAt(): number {
    return this._getRaw('remote_created_at') as number;
  }
  set remoteCreatedAt(value: number) {
    this._setRaw('remote_created_at', value);
  }

  get remoteUpdatedAt(): number {
    return this._getRaw('remote_updated_at') as number;
  }
  set remoteUpdatedAt(value: number) {
    this._setRaw('remote_updated_at', value);
  }
}

/** Cached variant snapshot. `product_external_ref` links it to its product. */
export class Variant extends Model {
  static table = 'variants';

  get externalRef(): string {
    return this._getRaw('external_ref') as string;
  }
  set externalRef(value: string) {
    this._setRaw('external_ref', value);
  }

  get productExternalRef(): string {
    return this._getRaw('product_external_ref') as string;
  }
  set productExternalRef(value: string) {
    this._setRaw('product_external_ref', value);
  }

  get name(): string {
    return this._getRaw('name') as string;
  }
  set name(value: string) {
    this._setRaw('name', value);
  }

  get sku(): string {
    return this._getRaw('sku') as string;
  }
  set sku(value: string) {
    this._setRaw('sku', value);
  }

  get barcode(): string | null {
    return this._getRaw('barcode') as string | null;
  }
  set barcode(value: string | null) {
    this._setRaw('barcode', value);
  }

  /** Exact decimal string from the server; never converted to a float. */
  get sellingPrice(): string {
    return this._getRaw('selling_price') as string;
  }
  set sellingPrice(value: string) {
    this._setRaw('selling_price', value);
  }

  get cost(): string | null {
    return this._getRaw('cost') as string | null;
  }
  set cost(value: string | null) {
    this._setRaw('cost', value);
  }

  get attributesJson(): string | null {
    return this._getRaw('attributes_json') as string | null;
  }
  set attributesJson(value: string | null) {
    this._setRaw('attributes_json', value);
  }

  get archivedAt(): number | null {
    return this._getRaw('archived_at') as number | null;
  }
  set archivedAt(value: number | null) {
    this._setRaw('archived_at', value);
  }

  get remoteUpdatedAt(): number {
    return this._getRaw('remote_updated_at') as number;
  }
  set remoteUpdatedAt(value: number) {
    this._setRaw('remote_updated_at', value);
  }
}

/** Local ledger of applied outbox positions, used for at-least-once idempotency. */
export class SyncEvent extends Model {
  static table = 'sync_events';

  get position(): string {
    return this._getRaw('position') as string;
  }
  set position(value: string) {
    this._setRaw('position', value);
  }

  get eventType(): string {
    return this._getRaw('event_type') as string;
  }
  set eventType(value: string) {
    this._setRaw('event_type', value);
  }

  get appliedAt(): number {
    return this._getRaw('applied_at') as number;
  }
  set appliedAt(value: number) {
    this._setRaw('applied_at', value);
  }
}

/** Small key/value table for device config and the catalog cursor. */
export class AppSetting extends Model {
  static table = 'app_settings';

  get settingKey(): string {
    return this._getRaw('setting_key') as string;
  }
  set settingKey(value: string) {
    this._setRaw('setting_key', value);
  }

  get value(): string {
    return this._getRaw('value') as string;
  }
  set value(value: string) {
    this._setRaw('value', value);
  }
}

/** Server-originated sale history (pulled from another device). */
export class RemoteSale extends Model {
  static table = 'remote_sales';

  get serverSaleId(): string {
    return this._getRaw('server_sale_id') as string;
  }
  set serverSaleId(value: string) {
    this._setRaw('server_sale_id', value);
  }

  get serverSaleNumber(): number {
    return this._getRaw('server_sale_number') as number;
  }
  set serverSaleNumber(value: number) {
    this._setRaw('server_sale_number', value);
  }

  get storeId(): string {
    return this._getRaw('store_id') as string;
  }
  set storeId(value: string) {
    this._setRaw('store_id', value);
  }

  get employeeUserId(): string {
    return this._getRaw('employee_user_id') as string;
  }
  set employeeUserId(value: string) {
    this._setRaw('employee_user_id', value);
  }

  get shiftId(): string | null {
    return this._getRaw('shift_id') as string | null;
  }
  set shiftId(value: string | null) {
    this._setRaw('shift_id', value);
  }

  get currencyCode(): string {
    return this._getRaw('currency_code') as string;
  }
  set currencyCode(value: string) {
    this._setRaw('currency_code', value);
  }

  get currencyScale(): number {
    return this._getRaw('currency_scale') as number;
  }
  set currencyScale(value: number) {
    this._setRaw('currency_scale', value);
  }

  get subtotal(): string {
    return this._getRaw('subtotal') as string;
  }
  set subtotal(value: string) {
    this._setRaw('subtotal', value);
  }

  get taxTotal(): string {
    return this._getRaw('tax_total') as string;
  }
  set taxTotal(value: string) {
    this._setRaw('tax_total', value);
  }

  get discountTotal(): string {
    return this._getRaw('discount_total') as string;
  }
  set discountTotal(value: string) {
    this._setRaw('discount_total', value);
  }

  get total(): string {
    return this._getRaw('total') as string;
  }
  set total(value: string) {
    this._setRaw('total', value);
  }

  get status(): string {
    return this._getRaw('status') as string;
  }
  set status(value: string) {
    this._setRaw('status', value);
  }

  get clientSaleId(): string | null {
    return this._getRaw('client_sale_id') as string | null;
  }
  set clientSaleId(value: string | null) {
    this._setRaw('client_sale_id', value);
  }

  get sourceEventPosition(): string {
    return this._getRaw('source_event_position') as string;
  }
  set sourceEventPosition(value: string) {
    this._setRaw('source_event_position', value);
  }

  get serverCreatedAt(): number {
    return this._getRaw('server_created_at') as number;
  }
  set serverCreatedAt(value: number) {
    this._setRaw('server_created_at', value);
  }

  get appliedAt(): number {
    return this._getRaw('applied_at') as number;
  }
  set appliedAt(value: number) {
    this._setRaw('applied_at', value);
  }
}

/** Server-originated sale line snapshot. */
export class RemoteSaleLine extends Model {
  static table = 'remote_sale_lines';

  get remoteSaleServerId(): string {
    return this._getRaw('remote_sale_server_id') as string;
  }
  set remoteSaleServerId(value: string) {
    this._setRaw('remote_sale_server_id', value);
  }

  get variantExternalRef(): string | null {
    return this._getRaw('variant_external_ref') as string | null;
  }
  set variantExternalRef(value: string | null) {
    this._setRaw('variant_external_ref', value);
  }

  get sku(): string {
    return this._getRaw('sku') as string;
  }
  set sku(value: string) {
    this._setRaw('sku', value);
  }

  get productName(): string {
    return this._getRaw('product_name') as string;
  }
  set productName(value: string) {
    this._setRaw('product_name', value);
  }

  get variantName(): string | null {
    return this._getRaw('variant_name') as string | null;
  }
  set variantName(value: string | null) {
    this._setRaw('variant_name', value);
  }

  get quantity(): string {
    return this._getRaw('quantity') as string;
  }
  set quantity(value: string) {
    this._setRaw('quantity', value);
  }

  get unitPrice(): string {
    return this._getRaw('unit_price') as string;
  }
  set unitPrice(value: string) {
    this._setRaw('unit_price', value);
  }

  get taxAmount(): string {
    return this._getRaw('tax_amount') as string;
  }
  set taxAmount(value: string) {
    this._setRaw('tax_amount', value);
  }

  get lineTotal(): string {
    return this._getRaw('line_total') as string;
  }
  set lineTotal(value: string) {
    this._setRaw('line_total', value);
  }
}

/** Server-originated sale tender snapshot. */
export class RemoteSaleTender extends Model {
  static table = 'remote_sale_tenders';

  get remoteSaleServerId(): string {
    return this._getRaw('remote_sale_server_id') as string;
  }
  set remoteSaleServerId(value: string) {
    this._setRaw('remote_sale_server_id', value);
  }

  get tenderType(): string {
    return this._getRaw('tender_type') as string;
  }
  set tenderType(value: string) {
    this._setRaw('tender_type', value);
  }

  get amount(): string {
    return this._getRaw('amount') as string;
  }
  set amount(value: string) {
    this._setRaw('amount', value);
  }

  get reference(): string | null {
    return this._getRaw('reference') as string | null;
  }
  set reference(value: string | null) {
    this._setRaw('reference', value);
  }
}

/** Local inventory balance mirror (server-originated). */
export class InventoryBalance extends Model {
  static table = 'inventory_balances';

  get storeId(): string {
    return this._getRaw('store_id') as string;
  }
  set storeId(value: string) {
    this._setRaw('store_id', value);
  }

  get variantExternalRef(): string {
    return this._getRaw('variant_external_ref') as string;
  }
  set variantExternalRef(value: string) {
    this._setRaw('variant_external_ref', value);
  }

  get quantity(): string {
    return this._getRaw('quantity') as string;
  }
  set quantity(value: string) {
    this._setRaw('quantity', value);
  }

  get lastAppliedPosition(): string {
    return this._getRaw('last_applied_position') as string;
  }
  set lastAppliedPosition(value: string) {
    this._setRaw('last_applied_position', value);
  }
}

export type LocalSaleStatus = 'pending' | 'synced' | 'rejected' | 'conflict';

/**
 * A sale committed to the terminal ledger. The receipt is readable offline forever;
 * `status` only describes delivery to the server. A local sale is never edited after
 * commit except for delivery metadata (status, server id/number, retry error).
 */
export class LocalSale extends Model {
  static table = 'local_sales';

  get clientSaleId(): string {
    return this._getRaw('client_sale_id') as string;
  }
  set clientSaleId(value: string) {
    this._setRaw('client_sale_id', value);
  }

  get storeId(): string {
    return this._getRaw('store_id') as string;
  }
  set storeId(value: string) {
    this._setRaw('store_id', value);
  }

  get storeName(): string {
    return this._getRaw('store_name') as string;
  }
  set storeName(value: string) {
    this._setRaw('store_name', value);
  }

  get employeeUserId(): string {
    return this._getRaw('employee_user_id') as string;
  }
  set employeeUserId(value: string) {
    this._setRaw('employee_user_id', value);
  }

  get employeeEmail(): string {
    return this._getRaw('employee_email') as string;
  }
  set employeeEmail(value: string) {
    this._setRaw('employee_email', value);
  }

  get employeeSessionId(): string | null {
    return this._getRaw('employee_session_id') as string | null;
  }
  set employeeSessionId(value: string | null) {
    this._setRaw('employee_session_id', value);
  }

  get employeeSessionToken(): string | null {
    return this._getRaw('employee_session_token') as string | null;
  }
  set employeeSessionToken(value: string | null) {
    this._setRaw('employee_session_token', value);
  }

  get shiftId(): string | null {
    return this._getRaw('shift_id') as string | null;
  }
  set shiftId(value: string | null) {
    this._setRaw('shift_id', value);
  }

  get status(): LocalSaleStatus {
    return this._getRaw('status') as LocalSaleStatus;
  }
  set status(value: LocalSaleStatus) {
    this._setRaw('status', value);
  }

  get currencyCode(): string {
    return this._getRaw('currency_code') as string;
  }
  set currencyCode(value: string) {
    this._setRaw('currency_code', value);
  }

  get currencyScale(): number {
    return this._getRaw('currency_scale') as number;
  }
  set currencyScale(value: number) {
    this._setRaw('currency_scale', value);
  }

  get taxRate(): string {
    return this._getRaw('tax_rate') as string;
  }
  set taxRate(value: string) {
    this._setRaw('tax_rate', value);
  }

  get taxInclusive(): boolean {
    return this._getRaw('tax_inclusive') as boolean;
  }
  set taxInclusive(value: boolean) {
    this._setRaw('tax_inclusive', value);
  }

  get taxRounding(): string {
    return this._getRaw('tax_rounding') as string;
  }
  set taxRounding(value: string) {
    this._setRaw('tax_rounding', value);
  }

  get subtotal(): string {
    return this._getRaw('subtotal') as string;
  }
  set subtotal(value: string) {
    this._setRaw('subtotal', value);
  }

  get discountTotal(): string {
    return this._getRaw('discount_total') as string;
  }
  set discountTotal(value: string) {
    this._setRaw('discount_total', value);
  }

  get taxTotal(): string {
    return this._getRaw('tax_total') as string;
  }
  set taxTotal(value: string) {
    this._setRaw('tax_total', value);
  }

  get total(): string {
    return this._getRaw('total') as string;
  }
  set total(value: string) {
    this._setRaw('total', value);
  }

  get tendersTotal(): string {
    return this._getRaw('tenders_total') as string;
  }
  set tendersTotal(value: string) {
    this._setRaw('tenders_total', value);
  }

  get changeTotal(): string {
    return this._getRaw('change_total') as string;
  }
  set changeTotal(value: string) {
    this._setRaw('change_total', value);
  }

  get clientCreatedAt(): number {
    return this._getRaw('client_created_at') as number;
  }
  set clientCreatedAt(value: number) {
    this._setRaw('client_created_at', value);
  }

  get serverSaleId(): string | null {
    return this._getRaw('server_sale_id') as string | null;
  }
  set serverSaleId(value: string | null) {
    this._setRaw('server_sale_id', value);
  }

  get serverSaleNumber(): number | null {
    return this._getRaw('server_sale_number') as number | null;
  }
  set serverSaleNumber(value: number | null) {
    this._setRaw('server_sale_number', value);
  }

  get serverCreatedAt(): number | null {
    return this._getRaw('server_created_at') as number | null;
  }
  set serverCreatedAt(value: number | null) {
    this._setRaw('server_created_at', value);
  }

  get attemptCount(): number {
    return this._getRaw('attempt_count') as number;
  }
  set attemptCount(value: number) {
    this._setRaw('attempt_count', value);
  }

  get lastError(): string | null {
    return this._getRaw('last_error') as string | null;
  }
  set lastError(value: string | null) {
    this._setRaw('last_error', value);
  }

  get lastErrorCode(): string | null {
    return this._getRaw('last_error_code') as string | null;
  }
  set lastErrorCode(value: string | null) {
    this._setRaw('last_error_code', value);
  }

  get syncedAt(): number | null {
    return this._getRaw('synced_at') as number | null;
  }
  set syncedAt(value: number | null) {
    this._setRaw('synced_at', value);
  }
}

export class LocalSaleLine extends Model {
  static table = 'local_sale_lines';

  get saleClientSaleId(): string {
    return this._getRaw('sale_client_sale_id') as string;
  }
  set saleClientSaleId(value: string) {
    this._setRaw('sale_client_sale_id', value);
  }

  get lineNumber(): number {
    return this._getRaw('line_number') as number;
  }
  set lineNumber(value: number) {
    this._setRaw('line_number', value);
  }

  get productId(): string {
    return this._getRaw('product_id') as string;
  }
  set productId(value: string) {
    this._setRaw('product_id', value);
  }

  get variantId(): string {
    return this._getRaw('variant_id') as string;
  }
  set variantId(value: string) {
    this._setRaw('variant_id', value);
  }

  get sku(): string {
    return this._getRaw('sku') as string;
  }
  set sku(value: string) {
    this._setRaw('sku', value);
  }

  get productName(): string {
    return this._getRaw('product_name') as string;
  }
  set productName(value: string) {
    this._setRaw('product_name', value);
  }

  get variantName(): string {
    return this._getRaw('variant_name') as string;
  }
  set variantName(value: string) {
    this._setRaw('variant_name', value);
  }

  get description(): string | null {
    return this._getRaw('description') as string | null;
  }
  set description(value: string | null) {
    this._setRaw('description', value);
  }

  get quantity(): string {
    return this._getRaw('quantity') as string;
  }
  set quantity(value: string) {
    this._setRaw('quantity', value);
  }

  get unitPrice(): string {
    return this._getRaw('unit_price') as string;
  }
  set unitPrice(value: string) {
    this._setRaw('unit_price', value);
  }

  get discount(): string {
    return this._getRaw('discount') as string;
  }
  set discount(value: string) {
    this._setRaw('discount', value);
  }

  get subtotal(): string {
    return this._getRaw('subtotal') as string;
  }
  set subtotal(value: string) {
    this._setRaw('subtotal', value);
  }

  get taxRate(): string {
    return this._getRaw('tax_rate') as string;
  }
  set taxRate(value: string) {
    this._setRaw('tax_rate', value);
  }

  get taxAmount(): string {
    return this._getRaw('tax_amount') as string;
  }
  set taxAmount(value: string) {
    this._setRaw('tax_amount', value);
  }

  get lineTotal(): string {
    return this._getRaw('line_total') as string;
  }
  set lineTotal(value: string) {
    this._setRaw('line_total', value);
  }
}

export class LocalSaleTender extends Model {
  static table = 'local_sale_tenders';

  get saleClientSaleId(): string {
    return this._getRaw('sale_client_sale_id') as string;
  }
  set saleClientSaleId(value: string) {
    this._setRaw('sale_client_sale_id', value);
  }

  get tenderType(): string {
    return this._getRaw('tender_type') as string;
  }
  set tenderType(value: string) {
    this._setRaw('tender_type', value);
  }

  get amount(): string {
    return this._getRaw('amount') as string;
  }
  set amount(value: string) {
    this._setRaw('amount', value);
  }

  get reference(): string | null {
    return this._getRaw('reference') as string | null;
  }
  set reference(value: string | null) {
    this._setRaw('reference', value);
  }

  get externalResult(): string | null {
    return this._getRaw('external_result') as string | null;
  }
  set externalResult(value: string | null) {
    this._setRaw('external_result', value);
  }

  get createdAt(): number {
    return this._getRaw('created_at') as number;
  }
  set createdAt(value: number) {
    this._setRaw('created_at', value);
  }
}

export class StoreShift extends Model {
  static table = 'store_shifts';

  get shiftId(): string {
    return this._getRaw('shift_id') as string;
  }
  set shiftId(value: string) {
    this._setRaw('shift_id', value);
  }

  get storeId(): string {
    return this._getRaw('store_id') as string;
  }
  set storeId(value: string) {
    this._setRaw('store_id', value);
  }

  get deviceId(): string {
    return this._getRaw('device_id') as string;
  }
  set deviceId(value: string) {
    this._setRaw('device_id', value);
  }

  get employeeUserId(): string {
    return this._getRaw('employee_user_id') as string;
  }
  set employeeUserId(value: string) {
    this._setRaw('employee_user_id', value);
  }

  get status(): string {
    return this._getRaw('status') as string;
  }
  set status(value: string) {
    this._setRaw('status', value);
  }

  get openedAt(): number {
    return this._getRaw('opened_at') as number;
  }
  set openedAt(value: number) {
    this._setRaw('opened_at', value);
  }

  get closedAt(): number | null {
    return this._getRaw('closed_at') as number | null;
  }
  set closedAt(value: number | null) {
    this._setRaw('closed_at', value);
  }

  get closedBy(): string | null {
    return this._getRaw('closed_by') as string | null;
  }
  set closedBy(value: string | null) {
    this._setRaw('closed_by', value);
  }
}
